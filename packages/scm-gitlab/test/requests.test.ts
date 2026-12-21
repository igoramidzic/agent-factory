import { expect, it, vi } from "vitest";
import { listGitLabRequests, ScmError } from "../src";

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
  expect(body.variables).toEqual({ path: "pay/ledger", state: "opened", after: "page" });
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
  await listGitLabRequests(options, "pay/ledger", { state: "merged" }, stop.signal);
  expect(sent(send.mock.calls[1]![1])).toMatchObject({
    variables: { state: "merged" },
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
