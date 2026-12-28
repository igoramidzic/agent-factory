import { beforeEach, describe, expect, it, vi } from "vitest";
import { githubChanges, githubHost } from "../src/github";
import { NoAccessError } from "../src/host";

const { run } = vi.hoisted(() => ({ run: vi.fn<(call: string, body: unknown) => unknown>() }));
vi.mock("node:child_process", () => ({
  execFile(
    _binary: string,
    args: string[],
    _options: unknown,
    done: (error: unknown, stdout: string, stderr: string) => void,
  ) {
    const call = `${args[args.indexOf("--method") + 1]} ${args[args.indexOf("--method") + 2]}`;
    return {
      stdin: {
        on: vi.fn(),
        end(body?: string) {
          const result = run(call, body && JSON.parse(body));
          if (typeof result === "number") done(new Error(), "", `gh: failure (HTTP ${result})`);
          else if (result instanceof Error) done(result, "", result.message);
          else done(null, JSON.stringify(result), "");
        },
      },
    };
  },
}));
beforeEach(() => void run.mockReset());

const signal = AbortSignal.timeout(60_000);
const head = "a".repeat(40);
const base = "b".repeat(40);
const host = githubHost("me/demo");
/** Answers by method and path. A number is an HTTP status. */
const answers = (replies: Record<string, unknown>) =>
  run.mockImplementation((call) => replies[call] ?? 404);

describe("what changed in the repositories of a GitHub owner", () => {
  const since = new Date("2026-12-26T10:00:00.500Z");
  const node = (number: number, changes: object = {}) => ({
    number,
    url: "https://github.com/me/demo/pull/" + number,
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    headRefOid: head,
    createdAt: "2026-12-26T09:00:00Z",
    updatedAt: "2026-12-26T10:30:00Z",
    author: { login: "sam" },
    repository: { databaseId: 12, nameWithOwner: "me/demo" },
    ...changes,
  });
  const reply = (nodes: object[], hasNextPage = false) => ({
    data: { search: { pageInfo: { hasNextPage }, nodes } },
  });
  const searched = () =>
    (run.mock.calls[0]![1] as { variables: { query: string } }).variables.query;

  it("comes in one search, with forks told apart", async () => {
    run.mockReturnValue(
      reply([
        node(1),
        node(2, { isDraft: true, isCrossRepository: true, author: null }),
        node(3, { state: "MERGED" }),
      ]),
    );
    expect(await githubChanges("me", since, signal)).toEqual({
      next: null,
      requests: [
        {
          projectId: "12",
          project: "me/demo",
          number: 1,
          url: "https://github.com/me/demo/pull/1",
          author: "sam",
          createdAt: "2026-12-26T09:00:00Z",
          headSha: head,
          open: true,
          draft: false,
          outside: false,
        },
        expect.objectContaining({ number: 2, draft: true, outside: true, author: null }),
        expect.objectContaining({ number: 3, open: false }),
      ],
    });
    expect(searched()).toBe(
      "is:pr archived:false user:me updated:>=2026-12-26T10:00:00Z sort:updated-asc",
    );
  });

  it("can be that of one repository, and says where to go on", async () => {
    run.mockReturnValue(reply([node(1)], true));
    const { next } = await githubChanges("me/demo", since, signal);
    expect(searched()).toContain("repo:me/demo");
    expect(next).toEqual(new Date("2026-12-26T10:30:00Z"));
    // However many changed in the same second, it gets further.
    run.mockReturnValue(reply([node(1, { updatedAt: "2026-12-26T10:00:00Z" })], true));
    expect((await githubChanges("me", since, signal)).next).toEqual(
      new Date("2026-12-26T10:00:01Z"),
    );
  });

  it("tells a refusal from an answer that never came", async () => {
    // The CLI is signed out.
    run.mockReturnValue(new Error("To get started with GitHub CLI, please run: gh auth login"));
    await expect(githubChanges("me", since, signal)).rejects.toThrow(NoAccessError);
    // Its own time was up, which says nothing about the account.
    const late = AbortSignal.abort(new DOMException("Too late", "TimeoutError"));
    await expect(githubChanges("me", since, late)).rejects.toThrow("Too late");
    for (const failure of [502, {}]) {
      run.mockReturnValue(failure);
      await expect(githubChanges("me", since, signal)).rejects.not.toThrow(NoAccessError);
    }
  });
});

describe("what people made of the comments on a pull request", () => {
  const comment = (id: number, groups: Record<string, number> | null) => ({
    fullDatabaseId: String(id),
    reactionGroups:
      groups &&
      Object.entries(groups).map(([content, totalCount]) => ({
        content,
        reactors: { totalCount },
      })),
  });

  it("is one entry for each reaction and answer, on threads and on plain comments", async () => {
    const said = (body: string, login: string | null, __typename = "User") => ({
      body,
      author: login && { login, __typename },
    });
    const pull = (state: string) => ({
      data: {
        repository: {
          pullRequest: {
            state,
            headRefOid: head,
            comments: { nodes: [comment(40, { HOORAY: 1, EYES: 0 })] },
            reviewThreads: {
              nodes: [
                {
                  isResolved: true,
                  opening: { nodes: [comment(31, { THUMBS_DOWN: 2 })] },
                  replies: {
                    nodes: [
                      said("The finding", "me"),
                      said("Not so.", "sam"),
                      said("Coverage is up.", "ci", "Bot"),
                      said("Agreed.", null),
                    ],
                  },
                },
                {
                  isResolved: false,
                  opening: { nodes: [comment(32, null)] },
                  replies: { nodes: [said("Another", "me")] },
                },
              ],
            },
          },
        },
      },
    });
    run.mockReturnValue(pull("OPEN"));
    expect(await host.feedback(4, signal)).toEqual({
      ended: null,
      headSha: head,
      comments: [
        { thread: "40", note: "40", resolved: false, reactions: ["HOORAY"], replies: [] },
        {
          thread: "31",
          note: "31",
          resolved: true,
          reactions: ["THUMBS_DOWN", "THUMBS_DOWN"],
          replies: [
            { author: "sam", body: "Not so." },
            { author: null, body: "Agreed." },
          ],
        },
        { thread: "32", note: "32", resolved: false, reactions: [], replies: [] },
      ],
    });
    run.mockReturnValue(pull("MERGED"));
    expect(await host.feedback(4, signal)).toMatchObject({ ended: "merged" });
    run.mockReturnValue(pull("CLOSED"));
    expect(await host.feedback(4, signal)).toMatchObject({ ended: "closed" });
    run.mockReturnValue({ data: { repository: { pullRequest: null } } });
    expect(await host.feedback(4, signal)).toBeNull();
  });
});

describe("the change of a pull request", () => {
  const files = "GET repos/me/demo/pulls/4/files?per_page=100&page=";
  const pull = (changes: object = {}) => ({
    changed_files: 1,
    head: { sha: head },
    base: { sha: base },
    ...changes,
  });
  const file = { sha: "1", filename: "a.ts", status: "modified", changes: 2, patch: "@@ -1 +1 @@" };

  it("tells apart files without a patch", async () => {
    const rest = { patch: undefined, changes: 0 };
    answers({
      [files + 1]: [
        file,
        { ...file, filename: "b.ts", previous_filename: "old.ts", status: "renamed", ...rest },
        { ...file, filename: "logo.png", status: "added", ...rest },
        { ...file, filename: "big.ts", patch: undefined, changes: 9000 },
        {
          ...file,
          filename: "__init__.py",
          status: "added",
          ...rest,
          sha: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
        },
      ],
      "GET repos/me/demo/pulls/4": pull({ changed_files: 5 }),
    });
    const diff = (await host.diff(4, head, signal))!;
    expect(diff).toMatchObject({ base, start: base, head, partial: false });
    expect(
      diff.files.map(({ oldPath, newPath, status, omitted }) => [
        oldPath,
        newPath,
        status,
        omitted,
      ]),
    ).toEqual([
      ["a.ts", "a.ts", "modified", undefined],
      ["old.ts", "b.ts", "renamed", undefined],
      ["logo.png", "logo.png", "added", "binary"],
      ["big.ts", "big.ts", "modified", "too large"],
      ["__init__.py", "__init__.py", "added", undefined],
    ]);
  });

  it("stops at what GitHub shows, and says so", async () => {
    const full = Array<unknown>(100).fill(file);
    answers({
      [files + 1]: full,
      [files + 2]: full,
      [files + 3]: full,
      "GET repos/me/demo/pulls/4": pull({ changed_files: 412 }),
    });
    const diff = (await host.diff(4, head, signal))!;
    expect(diff).toMatchObject({ partial: true, files: { length: 300 } });
  });

  it("counts from when its commit was made", async () => {
    const committed = (committer: object | null) =>
      answers({ ["GET repos/me/demo/commits/" + head]: { commit: { committer } } });
    committed({ date: "2026-12-26T10:00:00Z" });
    expect(await host.pushedAt(4, head, signal)).toEqual(new Date("2026-12-26T10:00:00Z"));
    committed(null);
    expect(await host.pushedAt(4, head, signal)).toBeNull();
  });

  it("is not there once there is a newer commit", async () => {
    answers({ [files + 1]: [file], "GET repos/me/demo/pulls/4": pull({ head: { sha: "new" } }) });
    expect(await host.diff(4, head, signal)).toBeNull();
  });
});

describe("a comment on a pull request", () => {
  const diff = { base, start: base, head };
  const line = { oldPath: "old.ts", newPath: "a.ts" };
  const route = "POST repos/me/demo/pulls/4/comments";
  const posted = { id: 31, html_url: "https://github.com/me/demo/pull/4#discussion_r31" };

  it.each([
    ["an added line", { old: null, new: 7 }, undefined, { side: "RIGHT", line: 7 }],
    ["a removed line", { old: 5, new: null }, undefined, { side: "LEFT", line: 5 }],
    [
      "the line it wants to replace",
      { old: 5, new: 7 },
      { from: 7, to: 7 },
      { side: "RIGHT", line: 7 },
    ],
    [
      "several lines it wants to replace",
      { old: null, new: 7 },
      { from: 5, to: 8 },
      { side: "RIGHT", line: 8, start_line: 5, start_side: "RIGHT" },
    ],
  ])("names %s as GitHub expects", async (_, numbers, replaces, place) => {
    answers({ [route]: posted });
    const at = { diff, line: { ...line, ...numbers }, ...(replaces && { replaces }) };
    expect(await host.comment(4, at, "Cap it", signal)).toEqual({
      thread: "31",
      url: posted.html_url,
    });
    expect(run).toHaveBeenCalledWith(route, {
      body: "Cap it",
      commit_id: head,
      path: "a.ts",
      ...place,
    });
  });

  it("can stand on the request itself, or be refused", async () => {
    answers({ "POST repos/me/demo/issues/4/comments": { id: 32 } });
    expect(await host.comment(4, null, "Cap it", signal)).toEqual({ thread: "32", url: null });
    run.mockReturnValue(422);
    expect(await host.comment(4, null, "Cap it", signal)).toBe("rejected");
    run.mockReturnValue(403);
    await expect(host.comment(4, null, "Cap it", signal)).rejects.toThrow(NoAccessError);
    run.mockReturnValue(502);
    await expect(host.comment(4, null, "Cap it", signal)).rejects.not.toThrow(NoAccessError);
  });

  const threads = (
    nodes: { id: string; root: number; isResolved?: boolean }[],
    startCursor: string | null = null,
  ) => ({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: { hasPreviousPage: startCursor !== null, startCursor },
            nodes: nodes.map(({ id, root, isResolved = false }) => ({
              id,
              isResolved,
              comments: { nodes: [{ fullDatabaseId: String(root) }] },
            })),
          },
        },
      },
    },
  });

  it("is resolved by the thread it opened, also when many came after it", async () => {
    run
      .mockReturnValueOnce(threads([{ id: "T2", root: 40 }], "before"))
      .mockReturnValueOnce(threads([{ id: "T1", root: 31 }]))
      .mockReturnValueOnce({ data: {} });
    expect(await host.resolve(4, "31", signal)).toBe(true);
    expect(run.mock.calls.map(([, body]) => (body as { variables: object }).variables)).toEqual([
      { owner: "me", name: "demo", number: 4, before: null },
      { owner: "me", name: "demo", number: 4, before: "before" },
      { thread: "T1" },
    ]);
  });

  it("stays as it is when it is resolved, not a thread, or not this account's to resolve", async () => {
    run.mockReturnValueOnce(threads([{ id: "T1", root: 31, isResolved: true }]));
    expect(await host.resolve(4, "31", signal)).toBe(true);
    run.mockReturnValueOnce(threads([]));
    expect(await host.resolve(4, "32", signal)).toBe(false);
    run
      .mockReturnValueOnce(threads([{ id: "T1", root: 31 }]))
      .mockReturnValueOnce(new Error("gh: Resource not accessible by personal access token"));
    expect(await host.resolve(4, "31", signal)).toBe(false);
    run.mockReturnValueOnce(threads([{ id: "T1", root: 31 }])).mockReturnValueOnce(502);
    await expect(host.resolve(4, "31", signal)).rejects.toThrow();
  });
});

describe("the summary of a review on GitHub", () => {
  const write = "POST repos/me/demo/issues/4/comments";
  const edit = "PATCH repos/me/demo/issues/comments/40";

  it("is written once and then kept up to date", async () => {
    answers({ [write]: { id: 40 }, [edit]: { id: 40 } });
    expect(await host.summarize(4, null, "One", signal)).toBe("40");
    expect(await host.summarize(4, "40", "Two", signal)).toBe("40");
    expect(run.mock.calls).toEqual([
      [write, { body: "One" }],
      [edit, { body: "Two" }],
    ]);
  });

  it("is written again after someone deleted it", async () => {
    answers({ [write]: { id: 41 } });
    expect(await host.summarize(4, "40", "Two", signal)).toBe("41");
    answers({ [write]: 422 });
    expect(await host.summarize(4, null, "Two", signal)).toBeNull();
    answers({ [edit]: 502 });
    await expect(host.summarize(4, "40", "Two", signal)).rejects.toThrow();
  });
});

describe("the account's own reactions to a pull request", () => {
  it("are told apart from those of others, and given and taken away", async () => {
    const group = (content: string, viewerHasReacted: boolean) => ({ content, viewerHasReacted });
    const reactionGroups = [group("EYES", true), group("THUMBS_UP", false), group("HEART", true)];
    run.mockReturnValue({
      data: { repository: { pullRequest: { id: "PR_1", reactionGroups } } },
    });
    const reactions = await host.reactions(4, signal);
    expect(reactions.own).toEqual(["reviewing"]);
    await reactions.remove("reviewing");
    await reactions.add("failed");
    expect(run.mock.calls.slice(1).map(([, body]) => body)).toEqual([
      {
        query: expect.stringContaining("removeReaction") as string,
        variables: { subject: "PR_1", content: "EYES" },
      },
      {
        query: expect.stringContaining("addReaction") as string,
        variables: { subject: "PR_1", content: "CONFUSED" },
      },
    ]);
    run.mockReturnValue({ data: { repository: { pullRequest: null } } });
    await expect(host.reactions(4, signal)).rejects.toThrow();
  });
});
