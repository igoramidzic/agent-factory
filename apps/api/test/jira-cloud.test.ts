import { JiraError, type JiraWrite } from "@af/core";
import { expect, it, vi } from "vitest";
import { createJiraClient, executeJiraWrite } from "../src/jira-cloud";

const access = {
  cloudId: "cloud-id",
  site: "https://example.atlassian.net",
  accessToken: "private-access-token",
};
const base = "https://api.atlassian.com/ex/jira/cloud-id/rest/api/3/";
const issue = "APP-24";
const signal = new AbortController().signal;
const link = { key: issue, url: access.site + "/browse/" + issue };
const person = { displayName: "Jo", accountId: "person:12" };
const transitions = [{ id: "5", name: "Complete", to: { name: "Done" } }];
function fixture(...results: unknown[]) {
  const requests: { path: string; method: string; body?: unknown }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    if (typeof url !== "string" || !url.startsWith(base)) throw new Error("unexpected endpoint");
    expect(options?.redirect).toBe("error");
    expect(options?.headers).toMatchObject({ Authorization: "Bearer " + access.accessToken });
    requests.push({
      path: url.slice(base.length),
      method: options?.method ?? "GET",
      body: typeof options?.body === "string" ? (JSON.parse(options.body) as unknown) : undefined,
    });
    const result = results.shift();
    if (result instanceof Error) throw result;
    if (result instanceof Response) return result;
    return result === undefined ? new Response(null, { status: 204 }) : Response.json(result);
  });
  return {
    fetch,
    requests,
    read: createJiraClient(access, fetch),
    write: (change: JiraWrite) => executeJiraWrite(access, change, { fetch, signal }),
  };
}

it("uses enhanced JQL search with private cursors bound to a specific query and strips unrelated fields", async () => {
  const { read, requests } = fixture(
    {
      issues: [
        {
          key: issue,
          fields: {
            summary: "Fix CI",
            assignee: { ...person, emailAddress: "private@example.com" },
            customfield: "private",
          },
        },
      ],
      nextPageToken: "opaque",
    },
    { issues: [] },
  );
  const page = {
    action: "search" as const,
    jql: "project = APP ORDER BY updated",
    nextPageToken: null,
  };
  expect(await read(page, signal)).toEqual({
    issues: [{ ...link, summary: "Fix CI", assignee: person }],
    cursor: "1",
  });
  await expect(read({ ...page, nextPageToken: "1", jql: "other" }, signal)).rejects.toThrow("JQL");
  expect(await read({ ...page, nextPageToken: "1" }, signal)).toEqual({ issues: [] });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    method: "POST",
    path: "search/jql",
    body: { jql: page.jql, maxResults: 15 },
  });
  expect(requests[1]?.body).toMatchObject({ nextPageToken: "opaque" });
});

it("reads bounded issue text, comments, transitions, projects and users", async () => {
  const { read, requests } = fixture(
    {
      key: issue,
      fields: {
        summary: "Fix CI",
        description: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Hello " },
                { type: "mention", attrs: { text: "@Jo", id: "private" } },
                { type: "hardBreak" },
                { type: "text", text: "See CI", marks: [{ href: "private" }] },
              ],
            },
          ],
        },
        parent: { key: "APP-1", fields: { secret: "private" } },
      },
    },
    {
      total: 2,
      comments: [
        { author: person, created: "now", body: "a".repeat(3100) },
        { created: "yesterday", body: null },
      ],
    },
    { transitions },
    { total: 1, values: [{ name: "App", key: "APP", self: "private" }] },
    { total: 1, issueTypes: [{ name: "Bug", subtask: false, self: "private" }] },
    [person],
    person,
  );
  expect(await read({ action: "issue", issue }, signal)).toEqual({
    ...link,
    summary: "Fix CI",
    description: "Hello @Jo\nSee CI",
    parent: { key: "APP-1" },
  });
  expect(await read({ action: "comments", issue, startAt: 5 }, signal)).toEqual({
    total: 2,
    comments: [
      { author: person, created: "now", body: "a".repeat(3000) + " [truncated]" },
      { created: "yesterday", body: "" },
    ],
  });
  expect(await read({ action: "transitions", issue }, signal)).toEqual(transitions);
  expect(await read({ action: "projects", query: "A & B", startAt: 0 }, signal)).toEqual({
    total: 1,
    values: [{ name: "App", key: "APP" }],
  });
  expect(await read({ action: "issueTypes", project: "APP", startAt: 0 }, signal)).toEqual({
    total: 1,
    issueTypes: [{ name: "Bug", subtask: false }],
  });
  expect(await read({ action: "users", query: "Jo & Mo" }, signal)).toEqual([person]);
  expect(await read({ action: "users", query: "" }, signal)).toEqual([person]);
  expect(requests.map((r) => r.path)).toEqual([
    expect.stringContaining("issue/APP-24?fields=summary"),
    "issue/APP-24/comment?orderBy=-created&maxResults=5&startAt=5",
    "issue/APP-24/transitions",
    "project/search?maxResults=25&startAt=0&query=A%20%26%20B",
    "issue/createmeta/APP/issuetypes?maxResults=50&startAt=0",
    "user/search?maxResults=10&query=Jo%20%26%20Mo",
    "myself",
  ]);
});

it("only submits the reviewed fields, with plain text converted to Atlassian documents", async () => {
  const { write, requests } = fixture(
    { key: issue },
    undefined,
    undefined,
    undefined,
    { id: "123" },
    { transitions },
    undefined,
  );
  const body = "CI\n\nNext";
  const document = {
    type: "doc",
    version: 1,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "CI" }] },
      { type: "paragraph", content: [] },
      { type: "paragraph", content: [{ type: "text", text: "Next" }] },
    ],
  };
  expect(
    await write({
      action: "create",
      project: "APP",
      issueType: "Bug",
      summary: "CI",
      description: body,
      assignee: person.accountId,
    }),
  ).toEqual(link);
  expect(await write({ action: "update", issue, summary: "New" })).toEqual(link);
  await write({ action: "update", issue, assignee: person.accountId });
  await write({ action: "update", issue, assignee: null });
  await write({ action: "comment", issue, body });
  await write({ action: "transition", issue, transitionId: "5", transitionName: "Complete" });
  expect(requests).toEqual([
    {
      path: "issue",
      method: "POST",
      body: {
        fields: {
          project: { key: "APP" },
          issuetype: { name: "Bug" },
          summary: "CI",
          description: document,
          assignee: { id: person.accountId },
        },
      },
    },
    { path: "issue/APP-24", method: "PUT", body: { fields: { summary: "New" } } },
    { path: "issue/APP-24/assignee", method: "PUT", body: { accountId: person.accountId } },
    { path: "issue/APP-24/assignee", method: "PUT", body: { accountId: null } },
    { path: "issue/APP-24/comment", method: "POST", body: { body: document } },
    { path: "issue/APP-24/transitions", method: "GET" },
    { path: "issue/APP-24/transitions", method: "POST", body: { transition: { id: "5" } } },
  ]);
});

it("checks transition identity immediately before writing and never replays a lost write", async () => {
  const { write, requests } = fixture({ transitions }, new Error("upstream credentials"));
  await expect(write({ action: "comment", issue: "../APP-2", body: "test" })).rejects.toThrow(
    "JQL",
  );
  await expect(write({ action: "comment", issue, body: "Bearer private-secret" })).rejects.toThrow(
    "JQL",
  );
  await expect(
    write({ action: "transition", issue, transitionId: "5", transitionName: "Reopen" }),
  ).rejects.toThrow("workflow");
  await expect(write({ action: "comment", issue, body: "Test" })).rejects.toThrow("unavailable");
  expect(requests.map((r) => r.method)).toEqual(["GET", "POST"]);
});

it("keeps malformed, oversized and credential-bearing upstream data out of errors and tool outputs", async () => {
  const { read } = fixture(
    new Response("credentials", { status: 403 }),
    new Response("credentials", { status: 400 }),
    new Response("credentials", { status: 500 }),
    new Response("credentials"),
    new Response("x".repeat(2 * 1024 * 1024 + 1)),
    { ...person, displayName: access.accessToken },
  );
  for (const code of [
    "denied",
    "invalid",
    "unavailable",
    "unavailable",
    "unavailable",
    "unavailable",
  ] as const)
    await expect(read({ action: "users", query: "" }, signal)).rejects.toEqual(new JiraError(code));
});
