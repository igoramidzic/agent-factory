import { expect, it, vi } from "vitest";
import {
  gitlabRequestStatuses,
  listGitLabRequests,
  listMyGitLabRequests,
  readGitLabRequest,
  ScmError,
} from "../src";

const node = {
  iid: "14",
  title: "Draft: Round totals",
  webUrl: "https://code.test/gitlab/pay/ledger/-/merge_requests/14",
  draft: true,
  state: "opened",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
  sourceBranch: "work/round",
  targetBranch: "main",
  author: { username: "ada" },
  labels: {
    nodes: [
      { title: "bug", color: "#d73a4a" },
      { title: "odd", color: "red" },
    ],
  },
  userNotesCount: 2,
  approved: true,
  headPipeline: { status: "SUCCESS" },
};
const project = (nodes: unknown[], next: string | null = null) => ({
  webUrl: "https://code.test/gitlab/pay/ledger",
  open: { count: 1 },
  merged: { count: 2 },
  closed: { count: 3 },
  all: { count: 6 },
  mergeRequests: { pageInfo: { hasNextPage: !!next, endCursor: next }, nodes },
});

const sent = (init?: RequestInit) =>
  JSON.parse(init?.body as string) as { query: string; variables: unknown };

function gitlab(reply: unknown, status = 200) {
  const send = vi.fn<typeof fetch>(async () => Response.json(reply, { status }));
  return { send, options: { url: "https://code.test/gitlab/", token: "personal", fetch: send } };
}

it("lists merge requests with a count per state using only the given token", async () => {
  const { send, options } = gitlab({
    data: {
      project: project(
        [
          node,
          { ...node, iid: "13", state: "merged", author: null, labels: null, headPipeline: null },
          { ...node, iid: "12", state: "closed", userNotesCount: null, approved: null },
          { ...node, iid: "11", state: "locked", headPipeline: { status: "CREATED" } },
        ],
        "next",
      ),
    },
  });
  const signal = new AbortController().signal;
  const list = await listGitLabRequests(
    options,
    "https://code.test/gitlab/pay/ledger.git",
    { state: "open", cursor: "page" },
    signal,
  );
  expect(list).toMatchObject({
    provider: "gitlab",
    url: "https://code.test/gitlab/pay/ledger/-/merge_requests",
    counts: { open: 1, merged: 2, closed: 3, all: 6 },
    next: "next",
  });
  expect(list.items).toEqual([
    {
      number: 14,
      title: "Draft: Round totals",
      url: node.webUrl,
      state: "open",
      draft: true,
      author: "ada",
      sourceBranch: "work/round",
      targetBranch: "main",
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      labels: [{ name: "bug", color: "#d73a4a" }, { name: "odd" }],
      comments: 2,
      approved: true,
      checks: "passed",
    },
    expect.objectContaining({
      number: 13,
      state: "merged",
      author: null,
      labels: [],
      checks: null,
    }),
    expect.objectContaining({ number: 12, state: "closed", comments: 0, approved: false }),
    expect.objectContaining({ number: 11, state: "open", checks: "pending" }),
  ]);
  const [url, init] = send.mock.calls[0]!;
  expect(url).toBe("https://code.test/gitlab/api/graphql");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer personal" },
  });
  const body = sent(init);
  expect(body.variables).toEqual({
    path: "pay/ledger",
    state: "opened",
    after: "page",
    branches: null,
  });
  expect(body.query).toMatch(/^query\(/);
  expect(body.query).not.toMatch(/mutation/);
});

it("asks for every state without a filter and stops with the caller", async () => {
  const { send, options } = gitlab({ data: { project: project([]) } });
  const stop = new AbortController();
  const list = await listGitLabRequests(options, "pay/ledger", { state: "all" }, stop.signal);
  expect(list).toMatchObject({ items: [], next: null });
  const init = send.mock.calls[0]![1]!;
  expect(sent(init)).toMatchObject({
    variables: { path: "pay/ledger", state: null, after: null },
  });
  expect(init.signal?.aborted).toBe(false);
  stop.abort();
  expect(init.signal?.aborted).toBe(true);
  await listGitLabRequests(
    options,
    "pay/ledger",
    { state: "merged", branch: "work/round" },
    stop.signal,
  );
  expect(sent(send.mock.calls[1]![1])).toMatchObject({
    variables: { state: "merged", branches: ["work/round"] },
  });
});

it("fails for a project the token cannot see, a refusal and an unsafe path", async () => {
  const signal = new AbortController().signal;
  const hidden = gitlab({ data: { project: null } });
  await expect(
    listGitLabRequests(hidden.options, "pay/ledger", { state: "open" }, signal),
  ).rejects.toMatchObject({ status: 404 });
  const refused = gitlab({ message: "401 Unauthorized" }, 401);
  await expect(
    listGitLabRequests(refused.options, "pay/ledger", { state: "open" }, signal),
  ).rejects.toBeInstanceOf(ScmError);
  await expect(
    listGitLabRequests(refused.options, "pay/../ledger", { state: "open" }, signal),
  ).rejects.toThrow();
  expect(refused.send).toHaveBeenCalledOnce();
});

const merge = {
  ...node,
  description: "y".repeat(20_001),
  diffStatsSummary: { additions: 3, deletions: 1, fileCount: 2 },
  approvedBy: { nodes: [{ username: "bo" }] },
  headPipeline: {
    status: "FAILED",
    jobs: {
      nodes: [
        { name: "test", status: "FAILED", webPath: "/gitlab/pay/ledger/-/jobs/9" },
        { name: "lint", status: "SUCCESS", webPath: "//elsewhere.test/x" },
        { name: null, status: null, webPath: null },
      ],
    },
  },
  notes: {
    nodes: [
      { body: "added 1 commit", createdAt: "2026-12-02T00:30:00Z", system: true, author: null },
      {
        body: "Looks right",
        createdAt: "2026-12-02T01:00:00Z",
        system: false,
        author: { username: "bo" },
      },
      { body: "Gone", createdAt: "2026-12-02T02:00:00Z", system: false, author: null },
    ],
  },
  commits: {
    nodes: [
      { sha: "b2", title: null, authoredDate: "2026-12-02T00:00:00Z", authorName: null },
      { sha: "a1", title: "Round", authoredDate: "2026-12-01T00:00:00Z", authorName: "Ada L" },
    ],
  },
};

it("reads one merge request with its jobs, commits and people's comments", async () => {
  const { send, options } = gitlab({ data: { project: { mergeRequest: merge } } });
  const signal = new AbortController().signal;
  const detail = await readGitLabRequest(options, "pay/ledger", 14, signal);
  expect(detail).toMatchObject({
    provider: "gitlab",
    number: 14,
    title: "Draft: Round totals",
    checks: "failed",
    additions: 3,
    deletions: 1,
    files: 2,
    approvedBy: ["bo"],
    runs: [
      { name: "test", status: "failed", url: "https://code.test/gitlab/pay/ledger/-/jobs/9" },
      { name: "lint", status: "passed" },
      { name: "", status: "pending" },
    ],
    commits: [
      { sha: "a1", title: "Round", author: "Ada L" },
      { sha: "b2", title: "", author: null },
    ],
    notes: [
      { author: "bo", body: "Looks right" },
      { author: null, body: "Gone" },
    ],
  });
  expect(detail.description).toHaveLength(20_000);
  expect(detail.runs[1]).not.toHaveProperty("url");
  const [url, init] = send.mock.calls[0]!;
  expect(url).toBe("https://code.test/gitlab/api/graphql");
  expect(init).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer personal" } });
  expect(sent(init).variables).toEqual({ path: "pay/ledger", iid: "14" });
  expect(sent(init).query).toMatch(/^query\(/);
  expect(sent(init).query).not.toMatch(/mutation/);
});

it("asks an older instance for less and fails for a request it cannot see", async () => {
  const signal = new AbortController().signal;
  const bare = {
    ...node,
    description: null,
    diffStatsSummary: null,
    approvedBy: null,
    headPipeline: null,
    notes: null,
  };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ errors: [{ message: "Field 'commits' doesn't exist" }] }),
    )
    .mockResolvedValueOnce(Response.json({ data: { project: { mergeRequest: bare } } }));
  const options = { url: "https://code.test/gitlab/", token: "personal", fetch: send };
  expect(await readGitLabRequest(options, "pay/ledger", 14, signal)).toMatchObject({
    description: "",
    additions: null,
    files: null,
    approvedBy: [],
    runs: [],
    commits: [],
    notes: [],
    checks: null,
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(sent(send.mock.calls[0]![1]).query).toContain("commits(");
  expect(sent(send.mock.calls[1]![1]).query).not.toContain("commits(");
  expect(sent(send.mock.calls[1]![1]).query).not.toContain("jobs(");

  const hidden = gitlab({ data: { project: { mergeRequest: null } } });
  await expect(readGitLabRequest(hidden.options, "pay/ledger", 15, signal)).rejects.toMatchObject({
    status: 404,
  });
});

it("reads what became of several merge requests in one read-only query", async () => {
  const nodes = [
    { ...node, diffStatsSummary: { additions: 42, deletions: 1 }, headPipeline: null },
    {
      ...node,
      iid: "9",
      state: "merged",
      diffStatsSummary: null,
      headPipeline: {
        status: "SUCCESS",
        all: { count: 5 },
        passed: { count: 3 },
        idle: { count: 2 },
      },
    },
  ];
  const { send, options } = gitlab({ data: { project: { mergeRequests: { nodes } } } });
  const signal = new AbortController().signal;
  expect(await gitlabRequestStatuses(options, "pay/ledger", [14, 9], signal)).toEqual([
    {
      number: 14,
      title: "Draft: Round totals",
      url: node.webUrl,
      state: "open",
      draft: true,
      checks: null,
      additions: 42,
      deletions: 1,
    },
    expect.objectContaining({
      number: 9,
      state: "merged",
      checks: "passed",
      checkCounts: { passed: 3, total: 3 },
      additions: null,
    }),
  ]);
  const body = sent(send.mock.calls[0]![1]);
  expect(body.variables).toEqual({ path: "pay/ledger", iids: ["14", "9"], first: 2 });
  expect(body.query).not.toMatch(/mutation/);
  const hidden = gitlab({ data: { project: null } });
  await expect(
    gitlabRequestStatuses(hidden.options, "pay/ledger", [14], signal),
  ).rejects.toMatchObject({ status: 404 });
});

it("reads merge requests without job counts where the instance cannot count them", async () => {
  const { send, options } = gitlab({ data: { project: { mergeRequests: { nodes: [node] } } } });
  send.mockResolvedValueOnce(Response.json({ errors: [{ message: "Unknown argument" }] }));
  const [status] = await gitlabRequestStatuses(
    options,
    "pay/ledger",
    [14],
    new AbortController().signal,
  );
  expect(status).toMatchObject({ number: 14, checks: "passed" });
  expect(status).not.toHaveProperty("checkCounts");
  expect(send).toHaveBeenCalledTimes(2);
  expect(sent(send.mock.calls[1]![1]).query).not.toContain("jobs(");
});

it.each([
  ["author", "authoredMergeRequests"],
  ["reviewer", "reviewRequestedMergeRequests"],
  ["assignee", "assignedMergeRequests"],
] as const)("lists what the token's account has a part in as %s", async (role, field) => {
  const mine = {
    ...project([node], "next").mergeRequests,
    count: 21,
    nodes: [{ ...node, project: { fullPath: "pay/ledger" } }],
  };
  const { send, options } = gitlab({ data: { currentUser: { mergeRequests: mine } } });
  const { signal } = new AbortController();
  const list = await listMyGitLabRequests(options, { role, state: "open" }, signal);
  expect(list).toMatchObject({
    count: 21,
    next: "next",
    items: [{ project: "pay/ledger", number: 14, checks: "passed" }],
  });
  const all = { role, state: "all", project: "pay/ledger", cursor: "next" } as const;
  await listMyGitLabRequests(options, all, signal);
  const asked = send.mock.calls.map(([, init]) => sent(init));
  expect(asked[0]!.query).toContain(`mergeRequests: ${field}(`);
  expect(asked.map(({ variables }) => variables)).toEqual([
    { path: null, state: "opened", after: null },
    { path: "pay/ledger", state: null, after: "next" },
  ]);
});

it("does not take a missing account for an empty list", async () => {
  const { options } = gitlab({ data: { currentUser: null } });
  await expect(
    listMyGitLabRequests(options, { role: "author", state: "open" }, AbortSignal.timeout(5000)),
  ).rejects.toThrow(ScmError);
});
