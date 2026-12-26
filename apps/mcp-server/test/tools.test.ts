import { ApiError, type AgentFactoryClient } from "@af/client";
import { ev, makeTask } from "@af/client/testing";
import type { EventDto } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { createTools, type Tool } from "../src/tools";

const ID = "aaaaaaaa-1111-4111-8111-111111111111";

type Fake = Record<string, ReturnType<typeof vi.fn>>;

/** Only what the tools call. Anything else is a mistake that fails the test. */
function fakeClient(overrides: Fake = {}): Fake {
  return {
    catalog: vi.fn(() => Promise.resolve({ tlas: [] })),
    createTask: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
    listTasks: vi.fn(() => Promise.resolve({ tasks: [makeTask()] })),
    getTask: vi.fn(() => Promise.resolve(makeTask())),
    listEvents: vi.fn(() => Promise.resolve({ events: [] as EventDto[] })),
    sendMessage: vi.fn(() => Promise.resolve(makeTask({ status: "queued", turns: 2 }))),
    cancel: vi.fn(() => Promise.resolve(makeTask({ status: "cancelled" }))),
    deleteTask: vi.fn(() => Promise.resolve()),
    streamEvents: vi.fn(async function* () {}),
    ...overrides,
  };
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
      "send_message",
      "submit_task",
      "wait_for_task",
    ]);
    expect(tools["submit_task"]?.description).toMatch(/private coding chat/);
    expect(tools["submit_task"]?.description).toMatch(/ask for it only when the user did/);
    // Descriptions send the caller to other tools, which have to exist.
    for (const { name, description } of Object.values(tools))
      for (const [mentioned] of description.matchAll(/\b[a-z]+_[a-z_]+\b/g))
        if (!["timeout_seconds", "after_seq"].includes(mentioned))
          expect(Object.keys(tools), `${name} mentions ${mentioned}`).toContain(mentioned);
  });
});

describe("send_message and submit_task", () => {
  it("send_message calls the client and reports like get_task", async () => {
    const fake = fakeClient();
    const tools = toolsFor(fake);
    const result = await tools["send_message"]?.call({ task_id: ID, text: "also add a test" });
    expect(fake["sendMessage"]).toHaveBeenCalledWith(ID, { text: "also add a test" });
    expect(result?.isError).toBeUndefined();
    expect(textOf(result as never)).toContain("Message sent");
    expect(textOf(result as never)).toContain("turns:    2");
    expect(result?.structuredContent).toHaveProperty("task");
    expect(tools["send_message"]?.description).toMatch(/starts its next turn/);
    expect(tools["send_message"]?.description).toMatch(/steers it/);
  });

  it("send_message reaches a chat that was given repositories after it started", async () => {
    const chat = { scopeVersion: 2, execute: true, edit: true, images: false };
    const fake = fakeClient({ getTask: vi.fn(() => Promise.resolve(makeTask({ chat }))) });
    await toolsFor(fake)["send_message"]?.call({ task_id: ID, text: "go on" });
    expect(fake["sendMessage"]).toHaveBeenCalledWith(ID, { text: "go on", scopeVersion: 2 });
  });

  it("send_message returns API conflicts as tool errors", async () => {
    const fake = fakeClient({
      sendMessage: vi.fn(() =>
        Promise.reject(new ApiError(409, "conflict", "This task is being cancelled.")),
      ),
    });
    const result = await toolsFor(fake)["send_message"]?.call({ task_id: ID, text: "x" });
    expect(result?.isError).toBe(true);
    expect(textOf(result as never)).toContain("being cancelled");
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
    const result = await toolsFor(fake)["list_tasks"]?.call({ status: "running,queued" });
    expect(fake["listTasks"]).toHaveBeenCalledWith({ status: "running,queued", limit: 20 });
    expect(textOf(result as never)).toContain(ID);
  });

  it("get_task shows the recent events that say something, and the answer whole", async () => {
    const author = { role: "author", messageId: "answer-1" };
    const events = [
      ...Array.from({ length: 20 }, (_, i) => ev(i + 1, "task.log", { message: `m${i + 1}` })),
      // The pieces of the answer as it streamed. They are in the completed turn too.
      ...Array.from({ length: 20 }, (_, i) =>
        ev(i + 21, "agent.message", { ...author, text: `piece ${i}` }),
      ),
      ev(41, "task.completed", { summary: "Added the retry.\nThe tests pass." }),
    ];
    const fake = fakeClient({ listEvents: vi.fn(() => Promise.resolve({ events })) });
    const result = await toolsFor(fake)["get_task"]?.call({ task_id: ID });
    const text = textOf(result as never);
    expect(text).toContain("Last 15 event(s)");
    expect(text).toContain("[20] m20");
    expect(text).not.toContain("[6] m6");
    expect(text).not.toContain("piece");
    expect(text).toContain("[41] | The tests pass.");
    expect(result?.structuredContent).toMatchObject({ lastSeq: 41 });
    expect(result?.structuredContent?.["recentEvents"]).toHaveLength(15);
  });

  it("get_task shows what a cancelled task had answered", async () => {
    const events = [
      ev(1, "agent.message", { role: "author", messageId: "answer-1", text: "Two callers " }),
      ev(2, "agent.message", { role: "author", messageId: "answer-1", text: "retry." }),
      ev(3, "task.cancelled"),
    ];
    const fake = fakeClient({ listEvents: vi.fn(() => Promise.resolve({ events })) });
    const result = await toolsFor(fake)["get_task"]?.call({ task_id: ID });
    expect(textOf(result as never)).toContain("  [3] | Two callers retry.\n  [3] Cancelled");
  });

  it("get_task_events pages by sequence number", async () => {
    const fake = fakeClient({
      listEvents: vi.fn(() =>
        Promise.resolve({ events: [ev(8, "user.message", { text: "use tabs" })] }),
      ),
    });
    const result = await toolsFor(fake)["get_task_events"]?.call({ task_id: ID, after_seq: 7 });
    expect(fake["listEvents"]).toHaveBeenCalledWith(ID, { after: 7, limit: 50 });
    expect(textOf(result as never)).toBe("[8] You: use tabs");
    expect(result?.structuredContent).toMatchObject({ lastSeq: 8 });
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
  it("returns at once for a task that has already stopped", async () => {
    const fake = fakeClient({
      getTask: vi.fn(() => Promise.resolve(makeTask({ status: "failed", error: "Lost." }))),
    });
    const result = await toolsFor(fake)["wait_for_task"]?.call({ task_id: ID });
    expect(result?.structuredContent).toMatchObject({ timedOut: false });
    expect(textOf(result as never)).toContain("error:    Lost.");
    expect(fake["streamEvents"]).not.toHaveBeenCalled();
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
