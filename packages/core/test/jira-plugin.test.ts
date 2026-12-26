import { expect, it, vi } from "vitest";
import {
  JiraError,
  runConversation,
  type ConversationOptions,
  type JiraClient,
  type JiraWrite,
  type RepositoryToolActivity,
} from "../src";
import { ScriptedModel, type ScriptedTurn } from "../src/testing";

const issue = "APP-42";
const transition = { issue, transitionId: "5", transitionName: "Done" };
const comment = { issue, body: "Looks good." };
function fixture(turns: ScriptedTurn[], read: JiraClient = async () => []) {
  const model = new ScriptedModel(() => [...turns, [{ text: "Ready to review." }]]);
  const client = vi.fn((...query: Parameters<JiraClient>) => {
    jira.used = true;
    return read(...query);
  });
  const propose = vi.fn(async (_write: JiraWrite) => {});
  const jira = { used: false, client, propose };
  const events: RepositoryToolActivity[] = [];
  const options: ConversationOptions = {
    prompt: "Look up APP-42 and propose changes.",
    jira,
    signal: new AbortController().signal,
    history: [],
    onActivity: async (event) => {
      events.push(event);
    },
    onText: async () => {},
    model: model.languageModel("chat"),
  };
  return { options, events, model, client, propose };
}

it("allows scoped reads and several distinctly reviewable proposals without exposing a Jira write operation", async () => {
  const { options, model, client, propose, events } = fixture(
    [
      [
        { tool: "jira_search", input: { jql: "project = APP", nextPageToken: null } },
        { tool: "jira_issue", input: { issue } },
        { tool: "jira_users", input: { query: "" } },
        { tool: "jira_comments", input: { issue, startAt: 5 } },
        { tool: "jira_issue_types", input: { project: "APP", startAt: 0 } },
        { tool: "jira_projects", input: { query: "APP", startAt: 0 } },
        { tool: "jira_transitions", input: { issue } },
      ],
      [
        { tool: "jira_propose_transition", input: transition },
        { tool: "jira_propose_comment", input: comment },
        { tool: "jira_propose_comment", input: comment },
        {
          tool: "jira_propose_create",
          input: {
            project: "APP",
            issueType: "Bug",
            summary: "Broken",
            description: null,
            assignee: "user:1",
          },
        },
        {
          tool: "jira_propose_update",
          input: { issue, summary: null, description: "New body", assignee: null, unassign: true },
        },
      ],
    ],
    async (q) =>
      q.action === "transitions" ? [{ id: "5", name: "Done" }] : { detail: "Untrusted test data" },
  );
  const response = await runConversation(options);
  expect(model.requests[0]?.system).toContain("A proposal changes nothing in Jira");
  expect(model.requests[0]?.system).not.toContain("No tools are available");
  expect(client.mock.calls.map(([query]) => query)).toEqual([
    { action: "search", jql: "project = APP", nextPageToken: null },
    { action: "issue", issue },
    { action: "users", query: "" },
    { action: "comments", issue, startAt: 5 },
    { action: "issueTypes", project: "APP", startAt: 0 },
    { action: "projects", query: "APP", startAt: 0 },
    { action: "transitions", issue },
  ]);
  expect(propose.mock.calls.map(([write]) => write)).toEqual([
    { action: "transition", ...transition },
    { action: "comment", ...comment },
    { action: "create", project: "APP", issueType: "Bug", summary: "Broken", assignee: "user:1" },
    { action: "update", issue, description: "New body", assignee: null },
  ]);
  expect(JSON.stringify(model.requests[2]?.messages)).toContain("Nothing changed in Jira yet");
  expect(JSON.stringify(model.requests[1]?.messages)).toContain("Untrusted test data");
  expect(JSON.stringify({ events, response })).not.toMatch(
    /Looks good|Untrusted test data|project = APP/,
  );
  expect(events).toContainEqual(expect.objectContaining({ tool: "jira_read", phase: "started" }));
  expect(events).toContainEqual(
    expect.objectContaining({ tool: "jira_propose", phase: "finished", isError: false }),
  );
});

it("withholds unauthorized or unsafe requests and hides upstream errors and sensitive data", async () => {
  const { options, model, client, propose, events } = fixture(
    [
      [
        { tool: "jira_issue", input: { issue: "../../other" } },
        { tool: "jira_search", input: { jql: "Bearer PRIVATE_token_credential" } },
        { tool: "jira_propose_comment", input: { issue, body: "password=unsafeValue" } },
        { tool: "jira_propose_transition", input: transition },
        { tool: "jira_propose_update", input: { issue, assignee: "one", unassign: true } },
        { tool: "jira_propose_update", input: { issue } },
        { tool: "jira_issue", input: { issue } },
        { tool: "jira_users", input: { query: "Lee" } },
        { tool: "jira_transitions", input: { issue } },
        { tool: "jira_propose_comment", input: comment },
      ],
    ],
    async (q) => {
      if (q.action === "issue") throw new JiraError("denied");
      if (q.action === "users") return { secret: "Bearer redactedValue" };
      throw new Error("Private failure");
    },
  );
  propose.mockRejectedValueOnce(new Error("Private failure"));
  await runConversation(options);
  expect(client).toHaveBeenCalledTimes(3);
  expect(propose).toHaveBeenCalledExactlyOnceWith({ action: "comment", ...comment });
  const results = JSON.stringify(model.requests[1]?.messages.at(-1));
  expect(results).toContain("permissions");
  expect(results).toContain("workflow");
  expect(results).toContain("Jira request failed");
  expect(JSON.stringify({ events, results })).not.toMatch(
    /Private failure|redactedValue|unsafeValue/,
  );
});

it("shows its words as it writes them until it turns to Jira", async () => {
  const lookup = { tool: "jira_issue", input: { issue } };
  const { options } = fixture([
    [{ text: "I’ll look that up." }, lookup],
    [{ text: "It is about exports." }, lookup],
  ]);
  const said: string[] = [];
  const notes: string[] = [];
  await runConversation({
    ...options,
    // Something to work with, as every chat has.
    documents: { list: [], save: vi.fn(), read: vi.fn() },
    onText: async (text) => void said.push(text),
    onNote: async (text) => void notes.push(text),
  });
  // What rests on Jira waits until access to it is checked again, after the model is done.
  expect(said.join("")).toBe("I’ll look that up.");
  expect(notes).toEqual(["I’ll look that up."]);

  const plain = fixture([]);
  const streamed: string[] = [];
  await runConversation({ ...plain.options, onText: async (text) => void streamed.push(text) });
  expect(streamed.join("")).toBe("Ready to review.");
  expect(plain.model.requests[0]?.system).toContain("They need not write @Jira");
});

it("offers tools only while it is connected", async () => {
  for (const jira of [undefined, "disconnected"] as const) {
    const { options, model } = fixture([]);
    await runConversation({ ...options, jira });
    expect(model.requests[0]?.tools).toEqual([]);
    expect(model.requests[0]?.system.includes("Settings > Plugins > Jira")).toBe(!!jira);
  }
});

it("omits Jira tools from special-purpose review and setup", async () => {
  const revision = { provider: "github" as const, ref: "main", sha: "a".repeat(40) };
  const repository = {
    authorize: async () => {},
    resolve: async () => revision,
    open: async () => ({
      revision,
      tree: async () => ({ entries: [], truncated: false }),
      blob: async () => Buffer.alloc(0),
    }),
  };
  const { options, model } = fixture([]);
  for (const extra of [{ reviewEvidence: "review" }, { setupEnvironment: "test" }]) {
    await runConversation({ ...options, ...extra, repository, intent: "ask" });
    expect(model.requests.at(-1)?.tools.some((t) => t.name.startsWith("jira_"))).toBe(false);
  }
  await runConversation({ ...options, repository, intent: "ask" });
  const names = model.requests.at(-1)?.tools.map((t) => t.name);
  expect(names).toContain("jira_issue");
  expect(names).toContain("jira_propose_comment");
});
