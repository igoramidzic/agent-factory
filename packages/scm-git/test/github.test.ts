import type { Publication } from "@af/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createGitHubScm, githubDirectory, openGitHubRepository } from "../src";

const { run } = vi.hoisted(() => ({
  run: vi.fn<(binary: string, args: string[], body: unknown) => unknown>(),
}));
vi.mock("node:child_process", () => ({
  execFile(
    binary: string,
    args: string[],
    _options: unknown,
    done: (error: unknown, stdout: string, stderr: string) => void,
  ) {
    return {
      stdin: {
        on: vi.fn(),
        end(body?: string) {
          const result = run(binary, args, body && JSON.parse(body));
          if (typeof result === "number")
            done(new Error(), "", "gh: failure (HTTP " + result + ")");
          else if (result instanceof Error) done(result, "", result.message);
          else done(null, JSON.stringify(result), "");
        },
      },
    };
  },
}));
const slug = "me/demo";
const scm = createGitHubScm({ dataDir: "unused" });
const input = { title: "test", body: "details", draft: true, head: "work/a", base: "main" };
const pr = {
  number: 3,
  html_url: "url",
  title: "test",
  state: "open",
  draft: true,
  user: { login: "me" },
  head: { ref: "work/a", sha: "hash", repo: { id: 1 } },
  base: { ref: "main", repo: { id: 1 } },
};
beforeEach(() => {
  run.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});
/** What Node reports when it stops a CLI that ran past its time limit. */
const hung = () => Object.assign(new Error(), { killed: true, code: null });
const offline = () => new Error("error connecting to api.github.com");

it("uses the host git bundle for GitHub and rejects other hosts", async () => {
  expect(await scm.getCloneAccess(slug)).toMatchObject({
    url: "https://github.com/me/demo.git",
    headers: {},
  });
  expect((await scm.getCloneAccess(slug)).bundle).toBeTypeOf("function");
  expect(() => scm.getCloneAccess("https://example.org/x/y")).toThrow(/GitHub/);
  expect(() => scm.getBranchHead("me/..", "main")).toThrow(/GitHub/);
  expect(() => scm.getRepo("/tmp/path")).toThrow(/GitHub/);
});

it("creates a draft via stdin and reuses a matching PR even after a race", async () => {
  run.mockReturnValueOnce([]).mockReturnValueOnce(pr);
  expect(await scm.openPullRequest(slug, input)).toEqual({
    number: 3,
    url: "url",
    authorLogin: "me",
  });
  expect(run).toHaveBeenCalledWith(
    "gh",
    expect.arrayContaining(["POST", "repos/me/demo/pulls", "--input", "-"]),
    input,
  );
  expect(run.mock.calls[0]?.[1].at(-1)).toContain("head=me%3Awork%2Fa&base=main");
  run.mockReturnValueOnce([]).mockReturnValueOnce(422).mockReturnValueOnce([pr]);
  expect(await scm.openPullRequest(slug, input)).toMatchObject({ number: 3 });
  run.mockReturnValueOnce([pr]);
  await scm.openPullRequest(slug, input);
  expect(run).toHaveBeenCalledTimes(6);
});

it("distinguishes missing, inaccessible, merged and fork PRs", async () => {
  run
    .mockReturnValueOnce(404)
    .mockReturnValueOnce(403)
    .mockReturnValueOnce({ ...pr, merged_at: "today" })
    .mockReturnValueOnce([{ ...pr, head: { ...pr.head, repo: null } }]);
  expect(await scm.getPullRequest(slug, 3)).toBeNull();
  await expect(scm.getPullRequest(slug, 3)).rejects.toThrow(/403/);
  expect(await scm.getPullRequest(slug, 3)).toMatchObject({ state: "merged", sameRepo: true });
  expect(await scm.listOpenPullRequests(slug, 10)).toMatchObject([
    { sameRepo: false, headSha: "hash", draft: true },
  ]);
});

it("updates, comments and skips ineligible reviewers", async () => {
  run.mockReturnValue({});
  await scm.updatePullRequest(slug, 3, { title: "next" });
  await scm.commentOnPullRequest(slug, 3, "done");
  expect(run).toHaveBeenCalledWith(
    "gh",
    expect.arrayContaining(["PATCH", "repos/me/demo/pulls/3"]),
    { title: "next" },
  );
  expect(run).toHaveBeenCalledWith(
    "gh",
    expect.arrayContaining(["POST", "repos/me/demo/issues/3/comments"]),
    { body: "done" },
  );
  run.mockReturnValueOnce(422);
  expect(await scm.requestReviewers(slug, 3, ["me", "alice"])).toMatchObject({
    requested: ["alice"],
    skipped: [{ login: "me" }],
  });
});

it("blocks writes in read-only mode", async () => {
  const reader = createGitHubScm({ dataDir: "unused", mode: "read-only" });
  await expect(reader.openPullRequest(slug, input)).rejects.toThrow(/read-only/);
  await expect(reader.commentOnPullRequest(slug, 3, "no")).rejects.toThrow(/read-only/);
  expect(run).not.toHaveBeenCalled();
});

it("lists all GitHub pages and projects only picker fields", async () => {
  const item = {
    full_name: "me/demo",
    default_branch: "main",
    permissions: { push: true },
    archived: false,
    description: null,
    extra: "private",
  };
  run
    .mockReturnValueOnce({ login: "me" })
    .mockReturnValueOnce([[item], [{ ...item, full_name: "me/other", permissions: {} }]])
    .mockReturnValueOnce(item);
  const status = await githubDirectory.status();
  expect(status.login).toBe("me");
  expect(status.projects.map((p) => p.canPush)).toEqual([true, false]);
  expect(run.mock.calls[1]?.[1]).toContain("--paginate");
  expect(await githubDirectory.get("me/demo")).toEqual({
    slug: "me/demo",
    description: "",
    defaultBranch: "main",
    canPush: true,
    archived: false,
  });
});

it("reads a GitHub tree and regular blob with only fixed GET requests at the resolved head", async () => {
  const sha = "a".repeat(40),
    root = "b".repeat(40),
    src = "c".repeat(40),
    id = "d".repeat(40);
  const signal = new AbortController().signal;
  run
    .mockReturnValueOnce({ default_branch: "release/test" })
    .mockReturnValueOnce({ object: { sha } })
    .mockReturnValueOnce({ sha, tree: { sha: root } })
    .mockReturnValueOnce({ tree: [{ mode: "040000", path: "src", sha: src }], truncated: false })
    .mockReturnValueOnce({
      tree: [{ mode: "100644", path: "a.ts", sha: id, size: 3 }],
      truncated: true,
    })
    .mockReturnValueOnce({ sha: id, encoding: "base64", content: "YWJj", size: 3 })
    .mockReturnValueOnce({ sha: id, encoding: "base64", size: 9999999 });
  const snapshot = await openGitHubRepository(slug, undefined, signal);
  expect(snapshot.revision).toEqual({ provider: "github", ref: "release/test", sha });
  expect(await snapshot.tree("src", true)).toEqual({
    entries: [{ mode: "100644", path: "src/a.ts", id, size: 3 }],
    truncated: true,
  });
  expect((await snapshot.blob(id)).toString()).toEqual("abc");
  await expect(snapshot.blob(id)).rejects.toMatchObject({ code: "size" });
  expect(run.mock.calls.map(([, args]) => args.at(-1))).toEqual(
    [
      "",
      "/git/ref/heads/release/test",
      "/git/commits/" + sha,
      "/git/trees/" + root,
      "/git/trees/" + src + "?recursive=1",
      "/git/blobs/" + id,
      "/git/blobs/" + id,
    ].map((path) => "repos/" + slug + path),
  );
  for (const [binary, args, body] of run.mock.calls) {
    expect(binary).toBe("gh");
    expect(args.slice(0, -1)).toEqual(["api", "--hostname", "github.com", "--method", "GET"]);
    expect(body).toBeUndefined();
  }
  run
    .mockReturnValueOnce({ sha, tree: { sha: root } })
    .mockReturnValueOnce({ tree: [], truncated: false });
  const pinned = await openGitHubRepository(slug, sha, signal);
  await expect(pinned.tree("missing", false)).rejects.toMatchObject({ code: "missing" });
  run.mockReturnValueOnce({ sha: root });
  await expect(openGitHubRepository(slug, sha, signal)).rejects.toMatchObject({
    code: "unavailable",
  });
});

it("retries a read that GitHub did not answer, then says the host was unreachable", async () => {
  vi.useFakeTimers();
  const sha = "a".repeat(40);
  const signal = new AbortController().signal;
  const commit = { sha, tree: { sha: "b".repeat(40) } };
  run.mockReturnValueOnce(hung()).mockReturnValueOnce(offline()).mockReturnValueOnce(commit);
  const opened = openGitHubRepository(slug, sha, signal);
  await vi.runAllTimersAsync();
  expect((await opened).revision.sha).toBe(sha);
  expect(run).toHaveBeenCalledTimes(3);

  run.mockReset().mockImplementation(offline);
  const failed = expect(openGitHubRepository(slug, sha, signal)).rejects.toMatchObject({
    code: "unreachable",
  });
  await vi.runAllTimersAsync();
  await failed;
  expect(run).toHaveBeenCalledTimes(3);
});

it("never repeats a refused read, a signed-out CLI, a cancelled read or a write", async () => {
  vi.useFakeTimers();
  const sha = "a".repeat(40);
  run.mockReturnValueOnce(404);
  await expect(openGitHubRepository(slug, sha, new AbortController().signal)).rejects.toThrow(
    /404/,
  );
  run.mockReturnValueOnce(new Error("To get started with GitHub CLI, please run: gh auth login"));
  await expect(openGitHubRepository(slug, sha, new AbortController().signal)).rejects.toThrow(
    /gh auth status/,
  );
  const cancel = new AbortController();
  run.mockImplementationOnce(() => {
    cancel.abort();
    return hung();
  });
  await expect(openGitHubRepository(slug, sha, cancel.signal)).rejects.toThrow();
  run.mockReturnValueOnce(hung());
  await expect(scm.commentOnPullRequest(slug, 3, "once")).rejects.toThrow();
  await vi.runAllTimersAsync();
  expect(run).toHaveBeenCalledTimes(4);
});

it("checks the publishing account and opens a ready pull request", async () => {
  const adapter = createGitHubScm({
    dataDir: "unused",
    author: { name: "Fixture", email: "test@example.test" },
  }).publication!(slug);
  run
    .mockReturnValueOnce({ login: "me" })
    .mockReturnValueOnce({ full_name: "ME/Demo", archived: false, permissions: { push: true } })
    .mockReturnValueOnce([{ ...pr, body: "details" }])
    .mockReturnValueOnce(pr);
  expect(await adapter.identity()).toMatchObject({
    account: "me",
    repository: "github.com/me/demo",
  });
  expect(await adapter.requests!(input.head)).toMatchObject([
    { number: 3, sameRepo: true, body: "details" },
  ]);
  const action = {
    branch: input.head,
    target: input.base,
    request: input,
  } as unknown as Publication;
  expect(await adapter.create!(action)).toBe("sent");
  expect(run.mock.calls.filter((c) => c[1].includes("POST")).map((c) => c[2])).toEqual([
    { ...input, draft: false },
  ]);
  run.mockReturnValueOnce(422);
  expect(await adapter.create!(action)).toBe("rejected");
  run.mockReturnValueOnce(500);
  await expect(adapter.create!(action)).rejects.toThrow();
  run
    .mockReturnValueOnce({ login: "me" })
    .mockReturnValueOnce({ full_name: slug, permissions: { push: false } });
  await expect(adapter.identity()).rejects.toThrow();
});

it("lists pull requests with a count per state in one read-only query", async () => {
  const { listGitHubRequests } = await import("../src");
  const node = {
    number: 7,
    title: "Round totals",
    url: "https://github.com/me/demo/pull/7",
    isDraft: true,
    state: "OPEN",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
    headRefName: "work/round",
    baseRefName: "main",
    author: { login: "ada" },
    labels: {
      nodes: [
        { name: "bug", color: "D73A4A" },
        { name: "odd", color: "red" },
      ],
    },
    totalCommentsCount: 3,
    reviewDecision: "APPROVED",
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  };
  const repository = {
    url: "https://github.com/me/demo",
    open: { totalCount: 1 },
    merged: { totalCount: 2 },
    closed: { totalCount: 3 },
    all: { totalCount: 6 },
    pullRequests: {
      pageInfo: { hasNextPage: true, endCursor: "next" },
      nodes: [
        node,
        { ...node, number: 6, state: "MERGED", author: null, labels: null, commits: { nodes: [] } },
        { ...node, number: 5, state: "CLOSED", totalCommentsCount: null, reviewDecision: null },
      ],
    },
  };
  run.mockReturnValueOnce({ data: { repository } });
  const signal = new AbortController().signal;
  const list = await listGitHubRequests(slug, { state: "open", cursor: "page" }, signal);
  expect(list).toMatchObject({
    provider: "github",
    url: "https://github.com/me/demo/pulls",
    counts: { open: 1, merged: 2, closed: 3, all: 6 },
    next: "next",
  });
  expect(list.items).toEqual([
    {
      number: 7,
      title: "Round totals",
      url: node.url,
      state: "open",
      draft: true,
      author: "ada",
      sourceBranch: "work/round",
      targetBranch: "main",
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      labels: [{ name: "bug", color: "#D73A4A" }, { name: "odd" }],
      comments: 3,
      approved: true,
      checks: "failed",
    },
    expect.objectContaining({ number: 6, state: "merged", author: null, labels: [], checks: null }),
    expect.objectContaining({ number: 5, state: "closed", comments: 0, approved: false }),
  ]);
  const [binary, args, body] = run.mock.calls[0]!;
  expect(binary).toBe("gh");
  expect(args).toEqual(expect.arrayContaining(["graphql", "--input", "-"]));
  expect(body).toMatchObject({
    variables: { owner: "me", name: "demo", states: ["OPEN"], after: "page", branch: null },
  });
  expect((body as { query: string }).query).toMatch(/^query\(/);
  expect((body as { query: string }).query).not.toMatch(/mutation/);

  run.mockReturnValueOnce({
    data: { repository: { ...repository, pullRequests: { pageInfo: {}, nodes: [] } } },
  });
  expect(await listGitHubRequests(slug, { state: "all", branch: "work/a" }, signal)).toMatchObject({
    next: null,
  });
  expect(run.mock.calls[1]![2]).toMatchObject({
    variables: { states: null, after: null, branch: "work/a" },
  });
  expect((body as { query: string }).query.match(/headRefName: \$branch/g)).toHaveLength(5);
  run.mockReturnValueOnce({ data: { repository: null } }).mockReturnValueOnce(403);
  await expect(listGitHubRequests(slug, { state: "open" }, signal)).rejects.toThrow(/did not list/);
  await expect(listGitHubRequests(slug, { state: "open" }, signal)).rejects.toThrow(/403/);
  await expect(
    listGitHubRequests("https://example.org/x/y", { state: "open" }, signal),
  ).rejects.toThrow(/GitHub/);
  expect(run).toHaveBeenCalledTimes(4);
});

it("reads one pull request with its checks, commits and comments", async () => {
  const { readGitHubRequest } = await import("../src");
  const commit = (oid: string, extra = {}) => ({
    commit: {
      oid,
      messageHeadline: "Round " + oid,
      committedDate: "2026-12-02T00:00:00Z",
      author: { name: "Ada L", user: { login: "ada" } },
      statusCheckRollup: null,
      ...extra,
    },
  });
  const pullRequest = {
    number: 7,
    title: "Round totals",
    url: "https://github.com/me/demo/pull/7",
    isDraft: false,
    state: "OPEN",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
    headRefName: "work/round",
    baseRefName: "main",
    author: { login: "ada" },
    labels: null,
    totalCommentsCount: 1,
    reviewDecision: null,
    body: "x".repeat(20_001),
    additions: 3,
    deletions: 1,
    changedFiles: 2,
    latestReviews: {
      nodes: [
        { state: "APPROVED", author: { login: "bo" } },
        { state: "COMMENTED", author: { login: "cy" } },
        { state: "APPROVED", author: null },
      ],
    },
    comments: {
      nodes: [
        { body: "Looks right", createdAt: "2026-12-02T01:00:00Z", author: { login: "bo" } },
        { body: "Gone", createdAt: "2026-12-02T02:00:00Z", author: null },
      ],
    },
    commits: {
      nodes: [
        commit("a1", { author: { name: "Ada L", user: null } }),
        commit("b2", {
          author: null,
          statusCheckRollup: {
            state: "FAILURE",
            contexts: {
              nodes: [
                {
                  __typename: "CheckRun",
                  name: "verify",
                  status: "COMPLETED",
                  conclusion: "SUCCESS",
                  detailsUrl: "https://github.com/me/demo/runs/1",
                },
                { __typename: "CheckRun", name: "odd", status: "COMPLETED", conclusion: "STALE" },
                { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: null },
                { __typename: "CheckRun", name: "queue", status: "QUEUED", conclusion: null },
                {
                  __typename: "StatusContext",
                  context: "ci/legacy",
                  state: "FAILURE",
                  targetUrl: "javascript:alert(1)",
                },
                { __typename: "StatusContext", context: "ci/new", state: "UNKNOWN" },
              ],
            },
          },
        }),
      ],
    },
  };
  run.mockReturnValueOnce({ data: { repository: { pullRequest } } });
  const signal = new AbortController().signal;
  const detail = await readGitHubRequest(slug, 7, signal);
  expect(detail).toMatchObject({
    provider: "github",
    number: 7,
    state: "open",
    checks: "failed",
    additions: 3,
    deletions: 1,
    files: 2,
    approvedBy: ["bo"],
    runs: [
      { name: "verify", status: "passed", url: "https://github.com/me/demo/runs/1" },
      { name: "odd", status: "failed" },
      { name: "build", status: "running" },
      { name: "queue", status: "pending" },
      { name: "ci/legacy", status: "failed" },
      { name: "ci/new", status: "pending" },
    ],
    commits: [
      { sha: "a1", title: "Round a1", author: "Ada L" },
      { sha: "b2", author: null },
    ],
    notes: [
      { author: "bo", body: "Looks right", at: "2026-12-02T01:00:00Z" },
      { author: null, body: "Gone" },
    ],
  });
  expect(detail.description).toHaveLength(20_000);
  expect(detail.runs[4]).not.toHaveProperty("url");
  const [, args, body] = run.mock.calls[0]!;
  expect(args).toEqual(expect.arrayContaining(["graphql", "--input", "-"]));
  expect(body).toMatchObject({ variables: { owner: "me", name: "demo", number: 7 } });
  expect((body as { query: string }).query).toMatch(/^query\(/);

  run.mockReturnValueOnce({ data: { repository: { pullRequest: null } } });
  await expect(readGitHubRequest(slug, 8, signal)).rejects.toThrow(/did not show/);
});

it("reads what became of several pull requests in one read-only query", async () => {
  const { githubRequestStatuses } = await import("../src");
  const node = {
    number: 24,
    title: "Count things",
    url: "https://github.com/me/demo/pull/24",
    isDraft: false,
    state: "OPEN",
    additions: 42,
    deletions: 0,
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: "PENDING",
              contexts: {
                checkRunCountsByState: [
                  { state: "SUCCESS", count: 2 },
                  { state: "NEUTRAL", count: 1 },
                  { state: "SKIPPED", count: 9 },
                  { state: "IN_PROGRESS", count: 1 },
                ],
                statusContextCountsByState: [{ state: "FAILURE", count: 1 }],
              },
            },
          },
        },
      ],
    },
  };
  const merged = { ...node, number: 8, state: "MERGED", commits: { nodes: [] } };
  run.mockReset().mockReturnValueOnce({ data: { repository: { r0: node, r1: merged, r2: null } } });
  const signal = new AbortController().signal;
  expect(await githubRequestStatuses(slug, [24, 8, 9], signal)).toEqual([
    {
      number: 24,
      title: "Count things",
      url: node.url,
      state: "open",
      draft: false,
      checks: "running",
      checkCounts: { passed: 3, total: 5 },
      additions: 42,
      deletions: 0,
    },
    expect.objectContaining({ number: 8, state: "merged", checks: null }),
  ]);
  const body = JSON.stringify(run.mock.calls[0]);
  expect(body).toContain("r0: pullRequest(number: 24)");
  expect(body).not.toContain("mutation");
  run.mockReturnValueOnce({ data: { repository: null } });
  await expect(githubRequestStatuses(slug, [24], signal)).rejects.toThrow(/did not show/);
});
