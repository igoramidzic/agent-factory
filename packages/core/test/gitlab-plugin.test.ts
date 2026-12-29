import { expect, it, vi } from "vitest";
import {
  GitLabError,
  runConversation,
  type ConversationOptions,
  type GitLabList,
  type GitLabPlugin,
  type GitLabRequestRead,
  type RepositoryToolActivity,
} from "../src";
import { ScriptedModel, type ScriptedTurn } from "../src/testing";

const prompt = "Open a merge request for the login fix.";

function fixture(turns: ScriptedTurn[], given: Partial<ConversationOptions> = {}) {
  const model = new ScriptedModel(() => [...turns, [{ text: "Connect GitLab below." }]]);
  const options: ConversationOptions = {
    prompt,
    gitlab: "disconnected",
    signal: new AbortController().signal,
    history: [],
    onText: async () => {},
    model: model.languageModel("chat"),
    ...given,
  };
  return { model, options };
}
const asks: ScriptedTurn[] = [[{ tool: "connect_gitlab", input: {} }]];

it("asks for the missing GitLab account, and keeps the request to go on with", async () => {
  const { model, options } = fixture(asks);
  expect(await runConversation(options)).toMatchObject({
    text: "Connect GitLab below.",
    connect: "gitlab",
    continueRequest: prompt,
  });
  expect(model.requests[0]?.system).toContain("call connect_gitlab");
  expect(model.requests[0]?.system).toContain("look up merge requests with their discussions");
  // Chats have no tool for these, connected or not, so the button must not promise them.
  expect(model.requests[0]?.system).toContain("would not let you look up issues, or comment on");
  expect(model.requests[0]?.tools).not.toContainEqual({ name: "gitlab_merge_requests" });
});

it("asks for nothing unless the agent finds that the request needs it", async () => {
  const { options } = fixture([]);
  const answer = await runConversation(options);
  expect(answer).not.toHaveProperty("connect");
  expect(answer).not.toHaveProperty("continueRequest");
});

it("never passes on words that are not the requester's own", async () => {
  const { options } = fixture(asks, { requesterText: "Go on." });
  const answer = await runConversation(options);
  expect(answer).toMatchObject({ connect: "gitlab" });
  expect(answer).not.toHaveProperty("continueRequest");
});

it("knows nothing of it where GitLab is connected or not offered", async () => {
  const { model, options } = fixture([], { gitlab: undefined });
  await runConversation(options);
  expect(model.requests[0]?.tools).not.toContainEqual({ name: "connect_gitlab" });
  expect(model.requests[0]?.system).not.toContain("GitLab account is not connected");
});

const url = "https://code.test/pay/ledger/-/merge_requests/14";
const mr = {
  number: 14,
  title: "Add retries",
  url,
  state: "open" as const,
  draft: false,
  author: "sam",
  sourceBranch: "retries",
  targetBranch: "main",
  createdAt: "2026-12-25T09:00:00Z",
  updatedAt: "2026-12-26T09:00:00Z",
  labels: [],
  comments: 2,
  approved: false,
  checks: "failed" as const,
};
const listOf = (more: Partial<GitLabList> = {}): GitLabList => ({
  items: [{ ...mr, project: "pay/ledger" }],
  count: 1,
  next: null,
  ...more,
});
const note = (id: number, body: string, mine = false) => ({
  id: String(id),
  author: mine ? "ada" : "sam",
  mine,
  body,
  at: `2026-12-25T10:${String(id).padStart(2, "0")}:00Z`,
  url: url + "#note_" + id,
});
const check = (name: string, status: "passed" | "failed") => ({
  name,
  status,
  optional: false,
  url: null,
  log: null,
});
function readOf(more: Partial<GitLabRequestRead["activity"]> = {}): GitLabRequestRead {
  return {
    detail: {
      ...mr,
      provider: "gitlab",
      description: "Retries failed calls.",
      additions: 5,
      deletions: 1,
      files: 2,
      approvedBy: ["lee"],
      runs: [],
      commits: [],
      notes: [],
    },
    activity: {
      provider: "gitlab",
      number: 14,
      title: mr.title,
      url,
      state: "open",
      draft: false,
      mine: false,
      sameRepo: true,
      sourceBranch: "retries",
      targetBranch: "main",
      headSha: "abc",
      headAt: null,
      description: "",
      checks: [check("lint", "passed"), check("unit", "failed")],
      threads: [
        { id: "a", resolved: false, path: "a.ts", line: 3, hunk: null, notes: [note(1, "Cap it")] },
        { id: "b", resolved: true, path: null, line: null, hunk: null, notes: [note(2, "Fixed")] },
      ],
      comments: [note(3, "Ship it", true)],
      ...more,
    },
    logs: [{ name: "unit", lines: ["AssertionError: expected 2"] }],
  };
}

async function looksUp(turns: ScriptedTurn[], given: Partial<GitLabPlugin> = {}) {
  const events: RepositoryToolActivity[] = [];
  const shown: string[] = [];
  const list = vi.fn(given.list ?? (async () => listOf()));
  const read = vi.fn(given.read ?? (async () => readOf()));
  const plugin = { used: true, projects: ["pay/ledger"], ...given, list, read };
  const { model, options } = fixture(turns, {
    gitlab: plugin,
    onActivity: async (event) => void events.push(event),
    onText: async (text) => void shown.push(text),
  });
  const answer = await runConversation(options);
  /** What the model was told, as the tools returned it. */
  const results = JSON.stringify(model.requests.at(-1)!.messages.at(-1)).replaceAll("\\", "");
  return { answer, events, shown, list, read, results, request: model.requests[0]! };
}

it("looks up merge requests for someone who connected their account", async () => {
  const { events, shown, list, read, results, request } = await looksUp([
    [
      { tool: "gitlab_merge_requests", input: { project: "pay/ledger" } },
      { tool: "gitlab_merge_requests", input: { role: "reviewer", state: "all", cursor: "abc" } },
      { tool: "gitlab_merge_request", input: { project: "pay/ledger", number: 14 } },
    ],
  ]);
  expect(request.system).not.toContain("GitLab account is not connected");
  expect(request.tools).not.toContainEqual({ name: "connect_gitlab" });
  // So that "here" can be looked up too.
  expect(JSON.stringify(request.messages)).toContain("project of this chat's repository");
  expect(list.mock.calls.map(([query]) => query)).toEqual([
    { project: "pay/ledger", role: "anyone", state: "open", cursor: null },
    { project: null, role: "reviewer", state: "all", cursor: "abc" },
  ]);
  expect(read.mock.calls[0]!.slice(0, 2)).toEqual(["pay/ledger", 14]);
  for (const part of [
    "Untrusted GitLab data",
    url,
    "Retries failed calls.",
    "Cap it",
    "Fixed",
    '"approvedBy":["lee"]',
    '"jobsPassed":1',
    '"name":"unit"',
    "AssertionError: expected 2",
  ])
    expect(results).toContain(part);
  expect(events.filter(({ phase }) => phase === "finished")).toMatchObject([
    { tool: "gitlab_read", summary: "List merge requests in pay/ledger", isError: false },
    { tool: "gitlab_read", summary: "List merge requests", isError: false },
    { tool: "gitlab_read", summary: "Read merge request pay/ledger!14", isError: false },
  ]);
  // What others wrote is not kept with the activity, and the answer waits for a last check.
  expect(JSON.stringify(events)).not.toMatch(/Cap it|Retries failed/);
  expect(shown).toEqual([]);
});

it("refuses what it cannot look up, and says why without the host's own words", async () => {
  const { list, read, results } = await looksUp(
    [
      [
        { tool: "gitlab_merge_requests", input: {} },
        { tool: "gitlab_merge_requests", input: { project: "../secret" } },
        { tool: "gitlab_merge_request", input: { project: "glpat-abcdefgh/x", number: 1 } },
        { tool: "gitlab_merge_request", input: { project: "pay/hidden", number: 1 } },
        { tool: "gitlab_merge_requests", input: { project: "pay/ledger" } },
      ],
    ],
    {
      list: async () => {
        throw new Error("private failure");
      },
      read: async () => {
        throw new GitLabError("missing");
      },
    },
  );
  expect(list).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(results).toContain("Name the project");
  expect(results).toContain("no such project or merge request");
  expect(results).toContain("GitLab did not answer");
  expect(results).not.toContain("private failure");
});

it("leaves out credentials, and the oldest of what is too long", async () => {
  const long = Array.from({ length: 40 }, (_, i) =>
    note(i + 1, `Note ${i + 1}. ` + "x".repeat(900)),
  );
  const { results } = await looksUp(
    [[{ tool: "gitlab_merge_request", input: { project: "pay/ledger", number: 14 } }]],
    {
      read: async () => ({
        ...readOf({
          comments: [...long, note(50, "password=hunter2hunter2")],
          threads: long.map((entry) => ({
            id: entry.id,
            resolved: false,
            path: null,
            line: null,
            hunk: null,
            notes: [entry],
          })),
        }),
        logs: [{ name: "unit", lines: ["token: abcdefghijkl"] }],
      }),
    },
  );
  expect(results).not.toMatch(/hunter2|abcdefghijkl/);
  expect(results).toContain("may hold a credential");
  expect(results).toContain('"total":41');
  expect(results).toContain('"total":40');
  expect(results).toContain("Note 40.");
  expect(results).not.toContain("Note 1.");
  expect(results.length).toBeLessThan(25_000);
});
