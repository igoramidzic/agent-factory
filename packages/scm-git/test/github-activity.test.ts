import { beforeEach, expect, it, vi } from "vitest";
import { ownGitHubRequests, readGitHubActivity, readGitHubLog, replyOnGitHub } from "../src";

const { run } = vi.hoisted(() => ({ run: vi.fn<(args: string[], body: unknown) => unknown>() }));
vi.mock("node:child_process", () => ({
  execFile(
    _binary: string,
    args: string[],
    _options: unknown,
    done: (error: unknown, stdout: string, stderr: string) => void,
  ) {
    return {
      stdin: {
        on: vi.fn(),
        end(body?: string) {
          const result = run(args, body && JSON.parse(body));
          if (typeof result === "number") done(new Error(), "", `gh: failure (HTTP ${result})`);
          else if (result instanceof Error) done(result, "", result.message);
          else done(null, typeof result === "string" ? result : JSON.stringify(result), "");
        },
      },
    };
  },
}));
beforeEach(() => void run.mockReset());
const signal = AbortSignal.timeout(60_000);

it("lists only the account's own requests in this repository, without forks", async () => {
  const node = {
    number: 4,
    updatedAt: "2026-12-25T10:00:00Z",
    headRefOid: "abc",
    isDraft: false,
    isCrossRepository: false,
    reviewDecision: null,
    totalCommentsCount: 2,
    repository: { nameWithOwner: "Me/Demo" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  };
  const nodes = [
    node,
    { ...node, number: 5, isCrossRepository: true },
    { ...node, number: 6, repository: { nameWithOwner: "me/other" } },
    { ...node, number: 7, commits: { nodes: [] } },
  ];
  run.mockReturnValue({ data: { viewer: { pullRequests: { nodes } } } });
  const listed = await ownGitHubRequests("me/demo", signal);
  expect(listed.map(({ number }) => number)).toEqual([4, 7]);
  expect(listed[0]!.fingerprint).toBe("abc 2026-12-25T10:00:00Z false  2 FAILURE");
  run.mockReturnValue({});
  await expect(ownGitHubRequests("me/demo", signal)).rejects.toThrow(/did not list/);
});

const person = (login: string, __typename = "User") => ({ login, __typename });
const note = (id: number, login: string, body: string, changes: object = {}) => ({
  fullDatabaseId: String(id),
  body,
  url: "https://github.com/me/demo/pull/4#" + id,
  authorAssociation: "MEMBER",
  author: person(login),
  createdAt: `2026-12-25T10:00:0${id % 10}Z`,
  isMinimized: false,
  ...changes,
});
const pr = {
  number: 4,
  title: "Add retries",
  url: "https://github.com/me/demo/pull/4",
  state: "OPEN",
  isDraft: true,
  isCrossRepository: false,
  body: "Why",
  headRefName: "retries",
  baseRefName: "main",
  headRefOid: "abc",
  author: person("me"),
  reviewThreads: {
    nodes: [
      {
        isResolved: false,
        path: "a.ts",
        line: null,
        originalLine: 7,
        root: { nodes: [{ fullDatabaseId: 11, diffHunk: "@@" }] },
        comments: {
          nodes: [
            note(11, "sam", "Cap it"),
            note(12, "stranger", "Hi", { authorAssociation: "NONE" }),
          ],
        },
      },
      {
        isResolved: false,
        path: "b.ts",
        line: 1,
        originalLine: 1,
        root: { nodes: [{ fullDatabaseId: 13, diffHunk: "" }] },
        comments: { nodes: [note(13, "stranger", "Buy", { authorAssociation: "NONE" })] },
      },
    ],
  },
  reviews: {
    nodes: [
      note(21, "sam", "Please change it", {
        state: "CHANGES_REQUESTED",
        submittedAt: "2026-12-25T11:00:00Z",
        createdAt: undefined,
      }),
      note(22, "sam", "", { state: "COMMENTED" }),
      note(23, "sam", "Not sent yet", { state: "PENDING" }),
    ],
  },
  comments: {
    nodes: [
      note(31, "me", "Mine", { authorAssociation: "NONE" }),
      note(32, "scanner", "Found one", {
        authorAssociation: "NONE",
        author: person("scanner", "Bot"),
      }),
      note(33, "sam", "Hidden", { isMinimized: true }),
      note(34, "ghost", "Gone", { author: null, authorAssociation: "NONE" }),
    ],
  },
  commits: {
    nodes: [
      {
        commit: {
          committedDate: "2026-12-25T09:00:00Z",
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: "CheckRun",
                  name: "test",
                  status: "COMPLETED",
                  conclusion: "FAILURE",
                  detailsUrl: "https://github.com/me/demo/actions/runs/1/job/99",
                },
                {
                  __typename: "CheckRun",
                  name: "e2e",
                  status: "IN_PROGRESS",
                  conclusion: null,
                  detailsUrl: null,
                },
                {
                  __typename: "CheckRun",
                  name: "lint",
                  status: "QUEUED",
                  conclusion: null,
                  detailsUrl: null,
                },
                {
                  __typename: "StatusContext",
                  context: "deploy",
                  state: "SUCCESS",
                  targetUrl: "javascript:x",
                },
              ],
            },
          },
        },
      },
    ],
  },
};
const answer = (changes: object = {}) => ({
  data: { viewer: { login: "me" }, repository: { pullRequest: { ...pr, ...changes } } },
});

it("reads checks, threads and comments, and leaves out what strangers wrote", async () => {
  run.mockReturnValue(answer());
  const activity = (await readGitHubActivity("me/demo", 4, signal))!;
  expect(activity).toMatchObject({
    number: 4,
    state: "open",
    draft: true,
    mine: true,
    sameRepo: true,
    sourceBranch: "retries",
    headAt: "2026-12-25T09:00:00Z",
  });
  expect(activity.checks).toEqual([
    {
      name: "test",
      status: "failed",
      optional: false,
      url: "https://github.com/me/demo/actions/runs/1/job/99",
      log: "99",
    },
    { name: "e2e", status: "running", optional: false, url: null, log: null },
    { name: "lint", status: "pending", optional: false, url: null, log: null },
    { name: "deploy", status: "passed", optional: false, url: null, log: null },
  ]);
  expect(activity.threads).toMatchObject([
    {
      id: "11",
      path: "a.ts",
      line: 7,
      hunk: "@@",
      notes: [{ id: "11", author: "sam", mine: false }],
    },
  ]);
  expect(activity.comments.map(({ id, mine, verdict }) => [id, mine, verdict])).toEqual([
    ["31", true, undefined],
    ["32", false, undefined],
    ["review-21", false, "changes_requested"],
  ]);
  expect(run.mock.calls[0]![1]).toMatchObject({
    variables: { owner: "me", name: "demo", number: 4 },
  });
  run.mockReturnValue(answer({ state: "MERGED", author: person("sam"), reviews: null }));
  expect(await readGitHubActivity("me/demo", 4, signal)).toMatchObject({
    state: "merged",
    mine: false,
  });
  run.mockReturnValue({ data: { viewer: { login: "me" }, repository: { pullRequest: null } } });
  expect(await readGitHubActivity("me/demo", 4, signal)).toBeNull();
  run.mockReturnValue({ message: "no" });
  await expect(readGitHubActivity("me/demo", 4, signal)).rejects.toThrow(/did not show/);
});

it("reads why a job failed, also with a CLI that knows no escape sequence flag", async () => {
  const log = [
    "2026-12-24T20:11:06.123Z ##[group]Run",
    "2026-12-24T20:11:07.123Z $ pnpm test",
    "2026-12-24T20:11:08.123Z \u001b[31mError: expected 1\u001b[0m",
    "2026-12-24T20:11:09.123Z ##[error]Process completed with exit code 1.",
    "2026-12-24T20:11:10.123Z ERROR: cleaning up failed",
  ].join("\n");
  const lines = ["Run", "$ pnpm test", "Error: expected 1", "Process completed with exit code 1."];
  run.mockReturnValue(log);
  expect(await readGitHubLog("me/demo", "99", signal)).toEqual(lines);
  expect(run.mock.calls[0]![0]).toContain("--allow-escape-sequences");
  run.mockReset();
  run.mockReturnValueOnce(new Error("unknown flag: --allow-escape-sequences")).mockReturnValue(log);
  expect(await readGitHubLog("me/demo", "99", signal)).toEqual(lines);
  expect(run.mock.calls[1]![0]).not.toContain("--allow-escape-sequences");
  run.mockReset();
  run.mockReturnValue(404);
  await expect(readGitHubLog("me/demo", "99", signal)).rejects.toThrow(/404/);
  run.mockReset();
  expect(await readGitHubLog("me/demo", "../secrets", signal)).toEqual([]);
  expect(run).not.toHaveBeenCalled();
});

it("answers a thread or the request, and tells a refusal from an unknown outcome", async () => {
  run.mockReturnValue({ html_url: "https://github.com/me/demo/pull/4#new" });
  const url = "https://github.com/me/demo/pull/4#new";
  expect(await replyOnGitHub("me/demo", 4, { thread: "11", body: "Why" }, signal)).toEqual({ url });
  expect(run.mock.lastCall![0]).toContain("repos/me/demo/pulls/4/comments/11/replies");
  expect(run.mock.lastCall![1]).toEqual({ body: "Why" });
  await replyOnGitHub("me/demo", 4, { thread: null, body: "Why" }, signal);
  expect(run.mock.lastCall![0]).toContain("repos/me/demo/issues/4/comments");
  run.mockReturnValue(403);
  expect(await replyOnGitHub("me/demo", 4, { thread: null, body: "Why" }, signal)).toBe("rejected");
  run.mockReset();
  expect(await replyOnGitHub("me/demo", 4, { thread: "1/x", body: "Why" }, signal)).toBe(
    "rejected",
  );
  expect(run).not.toHaveBeenCalled();
  run.mockReturnValue(502);
  await expect(
    replyOnGitHub("me/demo", 4, { thread: null, body: "Why" }, signal),
  ).rejects.toThrow();
});
