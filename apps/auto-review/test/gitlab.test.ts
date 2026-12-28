import { describe, expect, it, vi } from "vitest";
import { gitlabChanges, gitlabHost } from "../src/gitlab";
import { NoAccessError } from "../src/host";

const signal = AbortSignal.timeout(60_000);
const api = "https://code.test/gitlab/api";
const root = api + "/v4/projects/pay%2Fledger/merge_requests";
const head = "a".repeat(40);

/** A GitLab that answers by method and path. A number is an HTTP status. */
function gitlab(replies: Record<string, unknown>) {
  const sent: { call: string; body: unknown }[] = [];
  const send = vi.fn<typeof fetch>((input, init) => {
    const call = `${init?.method} ${(input as string).replace(root, "").replace(api, "")}`;
    sent.push({ call, body: init?.body ? JSON.parse(init.body as string) : undefined });
    const reply = replies[call] ?? 404;
    if (reply === 204) return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(
      typeof reply === "number"
        ? Response.json({ message: "no" }, { status: reply })
        : Response.json(reply),
    );
  });
  const options = { url: "https://code.test/gitlab/", token: "personal", fetch: send };
  return { host: gitlabHost(options, "pay/ledger"), changes: gitlabChanges(options), sent };
}

const since = new Date("2026-12-26T10:00:00.000Z");
const listed = (iid: number, changes: object = {}) => ({
  iid,
  project_id: 12,
  state: "opened",
  created_at: "2026-12-26T09:00:00.000Z",
  updated_at: "2026-12-26T10:30:00.000Z",
  web_url: `https://code.test/gitlab/pay/ledger/-/merge_requests/${iid}`,
  draft: false,
  sha: head,
  references: { full: "pay/ledger!" + iid },
  author: { username: "sam" },
  ...changes,
});
const query =
  "?state=all&scope=all&order_by=updated_at&sort=asc&updated_after=2026-12-26T10%3A00%3A00.000Z&per_page=100";
const group = (name: string) => `GET /v4/groups/${name}/merge_requests${query}`;

describe("what changed in a GitLab group", () => {
  it("comes in one call for all its projects", async () => {
    const { changes, sent } = gitlab({
      [group("pay%2Fcore")]: [
        listed(1),
        listed(2, { draft: true, author: null, references: { full: "pay/core/api!2" } }),
        listed(3, { state: "merged" }),
        // Its branch has nothing yet, and one that is just being merged is listed again.
        listed(4, { sha: null }),
        listed(5, { state: "locked" }),
      ],
    });
    const { requests, next } = await changes("pay/core", since, signal);
    expect(next).toBeNull();
    expect(sent).toHaveLength(1);
    expect(requests).toEqual([
      {
        projectId: "12",
        project: "pay/ledger",
        number: 1,
        url: "https://code.test/gitlab/pay/ledger/-/merge_requests/1",
        author: "sam",
        createdAt: "2026-12-26T09:00:00.000Z",
        headSha: head,
        open: true,
        draft: false,
        outside: false,
      },
      expect.objectContaining({ number: 2, draft: true, project: "pay/core/api", author: null }),
      expect.objectContaining({ number: 3, open: false }),
    ]);
  });

  it("says where to go on when there is more, and always gets further", async () => {
    const full = (updated_at: string) =>
      Array.from({ length: 100 }, (_, index) => listed(index, { updated_at }));
    const from = async (updated: string) =>
      (await gitlab({ [group("pay")]: full(updated) }).changes("pay", since, signal)).next;
    expect(await from("2026-12-26T10:30:00.000Z")).toEqual(new Date("2026-12-26T10:30:00.000Z"));
    expect(await from(since.toISOString())).toEqual(new Date(since.getTime() + 1));
  });

  it("can be that of a single project", async () => {
    const replies: Record<string, unknown> = { ["GET " + query]: [listed(1)] };
    const { changes, sent } = gitlab(replies);
    expect((await changes("pay/ledger", since, signal)).requests).toHaveLength(1);
    // It is known for one from then on. A group that takes over its name is still found.
    await changes("pay/ledger", since, signal);
    expect(sent.map(({ call }) => call.split("?")[0])).toEqual([
      "GET /v4/groups/pay%2Fledger/merge_requests",
      "GET ",
      "GET ",
    ]);
    delete replies["GET " + query];
    replies[group("pay%2Fledger")] = [listed(1), listed(2)];
    expect((await changes("pay/ledger", since, signal)).requests).toHaveLength(2);
  });

  it("tells a refusal from an answer that never came", async () => {
    const list = (status: number) =>
      gitlab({ [group("pay")]: status }).changes("pay", since, signal);
    for (const status of [401, 403, 404]) await expect(list(status)).rejects.toThrow(NoAccessError);
    await expect(list(503)).rejects.not.toThrow(NoAccessError);
    expect(
      await gitlab({})
        .host.read(4, signal)
        .catch((error: unknown) => error),
    ).toBeNull();
  });
});

it("reads a merge request from a fork whose pipeline the account cannot see", async () => {
  const { host, sent } = gitlab({
    "GET /4": {
      iid: 4,
      title: "Add retries",
      web_url: "https://code.test/4",
      state: "opened",
      source_branch: "retries",
      target_branch: "main",
      sha: head,
      description: null,
      source_project_id: 77,
      target_project_id: 12,
      author: { username: "sam" },
      head_pipeline: { id: 5, project_id: 77, sha: head, status: "failed" },
    },
    "GET /4/discussions?per_page=100&page=1": [],
    "GET /v4/user": { username: "review-bot" },
  });
  expect(await host.read(4, signal)).toMatchObject({ number: 4, state: "open", checks: [] });
  expect(sent).toHaveLength(3);
});

describe("what people made of the comments on a merge request", () => {
  const page = (nodes: object[], endCursor: string | null = null, state = "opened") => ({
    data: {
      project: {
        mergeRequest: {
          state,
          diffHeadSha: head,
          discussions: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes },
        },
      },
    },
  });
  const discussion = (id: string, note: number, resolved: boolean, ...names: string[]) => ({
    id: "gid://gitlab/Discussion/" + id,
    resolved,
    opening: {
      nodes: [
        {
          id: "gid://gitlab/DiffNote/" + note,
          awardEmoji: { nodes: names.map((name) => ({ name })) },
        },
      ],
    },
    replies: {
      nodes: [
        { system: false, body: "The finding", author: { username: "review-bot", bot: true } },
        { system: false, body: "Not so.", author: { username: "sam", bot: false } },
        { system: true, body: "changed this line", author: { username: "sam", bot: false } },
        { system: false, body: "Scanned.", author: { username: "scanner", bot: true } },
        { system: false, body: "Agreed.", author: null },
      ],
    },
  });
  const replies = [
    { author: "sam", body: "Not so." },
    { author: null, body: "Agreed." },
  ];

  it("is read for every thread, by the IDs its comments were posted under", async () => {
    const pages = [
      page([discussion("d1", 31, true, "thumbsup", "rocket_team")], "next"),
      page([
        discussion("d2", 32, false),
        { id: "x", resolved: false, opening: { nodes: [] }, replies: { nodes: [] } },
      ]),
    ];
    const { host, sent } = gitlab({
      get "POST /graphql"() {
        return pages.shift();
      },
    });
    expect(await host.feedback(4, signal)).toEqual({
      ended: null,
      headSha: head,
      comments: [
        {
          thread: "d1",
          note: "31",
          resolved: true,
          reactions: ["thumbsup", "rocket_team"],
          replies,
        },
        { thread: "d2", note: "32", resolved: false, reactions: [], replies },
      ],
    });
    expect(sent.map(({ body }) => (body as { variables: object }).variables)).toEqual([
      { project: "pay/ledger", number: "4", after: null },
      { project: "pay/ledger", number: "4", after: "next" },
    ]);
  });

  it("says how the request ended", async () => {
    const ended = async (state: string) =>
      (await gitlab({ "POST /graphql": page([], null, state) }).host.feedback(4, signal))!.ended;
    expect(await ended("merged")).toBe("merged");
    expect(await ended("closed")).toBe("closed");
    expect(await ended("locked")).toBeNull();
  });

  it("is nothing for a request that is gone, and no guess when GitLab fails", async () => {
    const read = (reply: unknown) => gitlab({ "POST /graphql": reply }).host.feedback(4, signal);
    expect(await read({ data: { project: { mergeRequest: null } } })).toBeNull();
    expect(await read({ data: { project: null } })).toBeNull();
    await expect(read({ errors: [{ message: "Timeout" }] })).rejects.toThrow();
    await expect(read(401)).rejects.toThrow(NoAccessError);
  });
});

describe("the change of a merge request", () => {
  const version = {
    id: 8,
    merge_request_id: 70,
    base_commit_sha: "b".repeat(40),
    start_commit_sha: "c".repeat(40),
    head_commit_sha: head,
    created_at: "2026-12-26T10:00:00.000Z",
    state: "collected",
    real_size: "2",
  };
  const file = { old_path: "a.ts", new_path: "a.ts", diff: "@@ -1 +1 @@\n-a\n+b\n" };
  const read = (changes: object, diffs: object[] = [file, { ...file, new_path: "b.ts" }]) =>
    gitlab({
      "GET /4/versions?per_page=1": [{ ...version, ...changes }],
      "GET /4/versions/8": { ...version, ...changes, diffs },
    }).host.diff(4, head, signal);

  it("is its newest version, with the commits that a comment on it names", async () => {
    expect(await read({})).toMatchObject({
      base: "b".repeat(40),
      start: "c".repeat(40),
      head,
      partial: false,
      files: [{ newPath: "a.ts", status: "modified" }, { newPath: "b.ts" }],
    });
    expect((await read({ real_size: "3" }))?.partial).toBe(true);
  });

  it("says when it was pushed, once GitLab knows", async () => {
    const pushed = (versions: object[]) =>
      gitlab({ "GET /4/versions?per_page=1": versions }).host.pushedAt(4, head, signal);
    expect(await pushed([version])).toEqual(since);
    expect(await pushed([{ ...version, head_commit_sha: "d".repeat(40) }])).toBeNull();
    expect(await pushed([])).toBeNull();
  });

  it("is not there while GitLab works it out, or once there is a newer commit", async () => {
    expect(await read({ head_commit_sha: "d".repeat(40) })).toBeNull();
    const none = gitlab({ "GET /4/versions?per_page=1": [] });
    expect(await none.host.diff(4, head, signal)).toBeNull();
  });
});

describe("a comment on a merge request", () => {
  const diff = { base: "b".repeat(40), start: "c".repeat(40), head };
  const line = { oldPath: "old.ts", newPath: "a.ts" };
  const position = {
    position_type: "text",
    base_sha: diff.base,
    start_sha: diff.start,
    head_sha: head,
    old_path: "old.ts",
    new_path: "a.ts",
  };

  it.each([
    ["an added line", { old: null, new: 7 }, { new_line: 7 }],
    ["a removed line", { old: 5, new: null }, { old_line: 5 }],
    ["an unchanged line", { old: 5, new: 7 }, { old_line: 5, new_line: 7 }],
  ])("names %s as GitLab expects", async (_, numbers, lines) => {
    const { host, sent } = gitlab({ "POST /4/discussions": { id: "d1", notes: [{ id: 31 }] } });
    const at = { diff, line: { ...line, ...numbers } };
    expect(await host.comment(4, at, "Cap it", signal)).toEqual({
      thread: "d1",
      url: "https://code.test/gitlab/pay/ledger/-/merge_requests/4#note_31",
    });
    expect(sent).toEqual([
      {
        call: "POST /4/discussions",
        body: { body: "Cap it", position: { ...position, ...lines } },
      },
    ]);
  });

  it("can stand on the request itself, or be refused", async () => {
    const { host, sent } = gitlab({ "POST /4/discussions": { id: "d2", notes: [{ id: 32 }] } });
    await host.comment(4, null, "Cap it", signal);
    expect(sent[0]!.body).toEqual({ body: "Cap it" });
    const post = (status: number) =>
      gitlab({ "POST /4/discussions": status }).host.comment(4, null, "Cap it", signal);
    expect(await post(400)).toBe("rejected");
    await expect(post(403)).rejects.toThrow(NoAccessError);
    await expect(post(502)).rejects.not.toThrow(NoAccessError);
  });

  it("is resolved where that is allowed", async () => {
    const route = "PUT /4/discussions/d1";
    const { host, sent } = gitlab({ [route]: { id: "d1", notes: [] } });
    expect(await host.resolve(4, "d1", signal)).toBe(true);
    expect(sent).toEqual([{ call: route, body: { resolved: true } }]);
    for (const status of [400, 403, 404])
      expect(await gitlab({ [route]: status }).host.resolve(4, "d1", signal)).toBe(false);
    await expect(gitlab({ [route]: 500 }).host.resolve(4, "d1", signal)).rejects.toThrow();
  });
});

describe("the summary of a review on GitLab", () => {
  it("is written once and then kept up to date", async () => {
    const { host, sent } = gitlab({ "POST /4/notes": { id: 40 }, "PUT /4/notes/40": { id: 40 } });
    expect(await host.summarize(4, null, "One", signal)).toBe("40");
    expect(await host.summarize(4, "40", "Two", signal)).toBe("40");
    expect(sent.map(({ call }) => call)).toEqual(["POST /4/notes", "PUT /4/notes/40"]);
  });

  it("is written again after someone deleted it", async () => {
    const { host } = gitlab({ "POST /4/notes": { id: 41 }, "PUT /4/notes/40": 404 });
    expect(await host.summarize(4, "40", "Two", signal)).toBe("41");
    expect(await gitlab({ "POST /4/notes": 400 }).host.summarize(4, null, "x", signal)).toBeNull();
    await expect(
      gitlab({ "PUT /4/notes/40": 500 }).host.summarize(4, "40", "x", signal),
    ).rejects.toThrow();
  });
});

describe("the account's own reactions to a merge request", () => {
  it("are told apart from those of others, and given and taken away", async () => {
    const award = (id: number, name: string, user: number) => ({ id, name, user: { id: user } });
    const { host, sent } = gitlab({
      "GET /v4/user": { id: 9 },
      "GET /4/award_emoji?per_page=100": [
        award(1, "eyes", 3),
        award(2, "eyes", 9),
        award(3, "thumbsup", 3),
        award(4, "rocket", 9),
      ],
      "POST /4/award_emoji": award(5, "thumbsup", 9),
      "DELETE /4/award_emoji/2": 204,
    });
    const reactions = await host.reactions(4, signal);
    expect(reactions.own).toEqual(["reviewing"]);
    await reactions.remove("reviewing");
    await reactions.add("done");
    expect(sent.slice(2)).toEqual([
      { call: "DELETE /4/award_emoji/2", body: {} },
      { call: "POST /4/award_emoji", body: { name: "thumbsup" } },
    ]);
  });
});
