import { randomUUID } from "node:crypto";
import {
  StoreError,
  type JiraBoard,
  type JiraDemoStore,
  type JiraIssue,
  type JiraQuery,
  type JiraWrite,
} from "@af/core";
import { expect, it, vi } from "vitest";
import { createDemoJiraClient, executeDemoJiraWrite } from "../src/jira-demo-client";

const viewer = randomUUID();
const sample = randomUUID();
const me = { accountId: viewer, displayName: "Robin" };
const issue = "CODI-101";
const link = { key: issue, url: "/jira?issue=101" };
const original: JiraIssue = {
  id: 101,
  revision: 5,
  summary: "Keyboard shortcuts",
  description: "Focus the search box",
  assignee: viewer,
  reporter: sample,
  label: "Experience",
  status: "Ready",
  kind: "Story",
  priority: "Medium",
};

function fixture() {
  const board: JiraBoard = {
    people: [
      { id: viewer, name: "Robin", sample: false },
      { id: sample, name: "Maya Chen", sample: true },
    ],
    issues: [
      original,
      {
        ...original,
        id: 102,
        summary: "Email alerts",
        description: "Avoid duplicates",
        priority: "High",
        kind: "Bug",
        assignee: null,
        status: "In progress",
        label: "",
      },
      {
        ...original,
        id: 103,
        summary: "Sign-in",
        description: "Fix retry",
        assignee: sample,
        reporter: viewer,
        priority: "Low",
        status: "Done",
      },
    ],
    comments: [
      {
        id: randomUUID(),
        issueId: 101,
        body: "Try Cmd+K",
        author: viewer,
        bot: false,
        createdAt: "yesterday",
        task: null,
      },
      {
        id: randomUUID(),
        issueId: 101,
        body: "Queued",
        author: null,
        bot: true,
        createdAt: "today",
        task: { id: randomUUID(), status: "running", mr: "private" },
      },
    ],
  };
  const store = {
    board: vi.fn(async () => board),
    change: vi.fn<JiraDemoStore["change"]>(async (_user, change) => ({
      id: change.action === "create" ? 104 : change.id,
    })),
    readComment: vi.fn(),
    reply: vi.fn(),
  };
  const client = createDemoJiraClient(store, viewer);
  const read = (input: JiraQuery) => client(input, new AbortController().signal);
  const search = (jql: string, nextPageToken: string | null = null) =>
    read({ action: "search", jql, nextPageToken });
  const write = (input: JiraWrite) => executeDemoJiraWrite(store, viewer, input);
  return { store, board, client, read, search, write };
}

it("reads real board data as the viewer without exposing task receipts", async () => {
  const { read, store } = fixture();
  expect(await read({ action: "issue", issue })).toMatchObject({
    ...link,
    description: original.description,
    assignee: me,
    labels: ["Experience"],
  });
  expect(store.board).toHaveBeenCalledWith(viewer);
  expect(await read({ action: "users", query: "" })).toEqual([me]);
  expect(await read({ action: "users", query: "maya" })).toEqual([
    { accountId: sample, displayName: "Maya Chen" },
  ]);
  expect(await read({ action: "projects", query: "platform", startAt: 0 })).toEqual({
    total: 1,
    values: [{ key: "CODI", name: "Codi Platform" }],
  });
  expect(await read({ action: "issueTypes", project: "CODI", startAt: 2 })).toEqual({
    total: 3,
    issueTypes: [{ name: "Bug", subtask: false }],
  });
  expect(await read({ action: "comments", issue, startAt: 0 })).toEqual({
    total: 2,
    comments: [
      { author: { displayName: "Codi-Integration" }, created: "today", body: "Queued" },
      { author: me, created: "yesterday", body: "Try Cmd+K" },
    ],
  });
  const moves = await read({ action: "transitions", issue });
  expect(moves).not.toContainEqual(expect.objectContaining({ name: "Ready" }));
  expect(moves).toContainEqual({ id: "8", name: "Done", to: { name: "Done" } });
  await expect(read({ action: "issue", issue: "APP-101" })).rejects.toMatchObject({
    code: "denied",
  });
  await expect(read({ action: "issueTypes", project: "APP", startAt: 0 })).rejects.toMatchObject({
    code: "invalid",
  });
});

it.each([
  ["assignee = currentUser() AND resolution IS EMPTY", [101]],
  ["resolution = Unresolved ORDER BY key", [101, 102]],
  ["assignee IS EMPTY and statusCategory = 'In progress'", [102]],
  [
    'project = "Codi Platform" AND status in ("In progress",Ready) order by priority desc',
    [102, 101],
  ],
  ["labels IS NOT EMPTY and reporter = currentUser()", [103]],
  ['assignee = "Maya Chen" and statusCategory = Done', [103]],
  ['project = CODI and type not in ("Bug") order by created DESC', [103, 101]],
  ['key != CODI-101 and description !~ "retry"', [102]],
  ['text ~ "Cmd+K"', [101]],
  ['summary ~ "sign-in"', [103]],
  ["priority = high and issuetype = Bug", [102]],
  ["issuekey IN (CODI-102, CODI-101) ORDER BY summary ASC", [102, 101]],
  ["ORDER BY status", [101, 102, 103]],
  ["project = OTHER", []],
] as const)("supports %s", async (jql, ids) => {
  expect(await fixture().search(jql)).toMatchObject({
    total: ids.length,
    issues: ids.map((id) => ({ key: "CODI-" + id })),
  });
});

it("pages results and discloses missing update timestamps", async () => {
  const { board, search } = fixture();
  board.issues = Array.from({ length: 16 }, (_, index) => ({ ...original, id: index + 1 }));
  const jql = "project = CODI ORDER BY key DESC";
  expect(await search(jql)).toMatchObject({ total: 16, cursor: "1" });
  expect(await search(jql, "1")).toMatchObject({ total: 16, issues: [{ key: "CODI-1" }] });
  await expect(search("project = OTHER", "1")).rejects.toMatchObject({ code: "invalid" });
  expect(await search("project = CODI ORDER BY updated DESC")).toMatchObject({
    warning: "The demo board has no update timestamps. Results are in board order.",
  });
});

it("rejects unknown, malformed or incomplete filters even after an empty match", async () => {
  const { search } = fixture();
  for (const jql of [
    "",
    "project = OTHER AND unknown = field",
    "project = CODI OR key = CODI-1",
    "status = currentUser()",
    "status = 'Ready",
    "status not in Ready",
    "status in (Ready",
    "priority > 10",
    'text ~ "prefix*"',
    Array(13).fill("project = CODI").join(" AND "),
    "status ~ Ready",
    "assignee IS me",
    "ORDER status",
    "ORDER BY sprint",
    "key = CODI-1 garbage",
  ])
    await expect(search(jql)).rejects.toMatchObject({ code: "invalid" });
});

it("applies reviewed writes with current revisions and distinguishes omitted and cleared assignees", async () => {
  const { write, store } = fixture();
  expect(
    await write({ action: "create", project: "CODI", issueType: "Task", summary: "Fresh" }),
  ).toEqual({ key: "CODI-104", url: "/jira?issue=104" });
  expect(
    await write({ action: "update", issue, summary: "Updated", description: "New details" }),
  ).toEqual(link);
  await write({ action: "update", issue, assignee: sample });
  await write({ action: "update", issue, assignee: null });
  await write({ action: "transition", issue, transitionId: "8", transitionName: "Done" });
  const body = "@Codi-Integration implement this ticket in TEAM/app";
  expect(await write({ action: "comment", issue, body })).toEqual(link);
  const target = { id: 101, revision: 5 };
  expect(store.change.mock.calls).toEqual([
    [
      viewer,
      {
        action: "create",
        fields: {
          summary: "Fresh",
          description: "",
          kind: "Task",
          priority: "Medium",
          label: "",
          assignee: null,
          status: "New",
        },
      },
    ],
    [
      viewer,
      { action: "update", ...target, fields: { summary: "Updated", description: "New details" } },
    ],
    [viewer, { action: "update", ...target, fields: { assignee: sample } }],
    [viewer, { action: "update", ...target, fields: { assignee: null } }],
    [viewer, { action: "update", ...target, fields: { status: "Done" } }],
    [viewer, { action: "comment", ...target, body, nonce: expect.any(String) as unknown }],
  ]);
  expect(store.change.mock.calls[1]?.[1]).not.toHaveProperty("fields.assignee");
  expect(store.readComment).not.toHaveBeenCalled();
  expect(store.reply).not.toHaveBeenCalled();
});

it("rejects unsupported writes and maps cancellation and failures without exposing details", async () => {
  const { write, store, client } = fixture();
  await expect(client({ action: "issue", issue }, AbortSignal.abort())).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(store.board).not.toHaveBeenCalled();
  for (const input of [
    { action: "create", project: "X", issueType: "Task", summary: "bad project" },
    { action: "create", project: "CODI", issueType: "Epic", summary: "bad type" },
    { action: "update", issue, assignee: "not-a-uuid" },
    { action: "comment", issue, body: "a".repeat(4001) },
    { action: "comment", issue, body: "Bearer secret-token-value" },
  ] as const)
    await expect(write(input)).rejects.toMatchObject({ code: "invalid" });
  await expect(
    write({ action: "transition", issue, transitionId: "1", transitionName: "Done" }),
  ).rejects.toMatchObject({ code: "stale" });
  expect(store.change).not.toHaveBeenCalled();
  store.change.mockRejectedValueOnce(new StoreError("conflict", "private store message"));
  await expect(write({ action: "update", issue, summary: "New" })).rejects.toMatchObject({
    code: "invalid",
  });
  store.board.mockRejectedValueOnce(new Error("private store message"));
  await expect(write({ action: "update", issue, summary: "New" })).rejects.toThrow(
    "Jira is unavailable",
  );
});
