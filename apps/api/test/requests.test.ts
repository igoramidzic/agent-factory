import { ApiError, createClient } from "@af/client";
import {
  initialState,
  loadEnv,
  type FactoryConfig,
  type Repo,
  type RepositoryRequestDetail,
  type RepositoryRequests,
  type RequestStatus,
} from "@af/core";
import { syncCatalog, type PushedRequest } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import * as github from "@af/scm-git";
import * as gitlab from "@af/scm-gitlab";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createAuthProvider, generateToken, hashToken } from "../src/auth";
import { taskRequests } from "../src/requests";

const repo: Repo = {
  id: "repo",
  tlaId: "tla",
  tlaKey: "PAY",
  name: "Ledger",
  slug: "org/ledger",
  aliases: [],
  description: "",
  scmProvider: "gitlab",
  defaultBranch: "main",
  readOnly: true,
};
const task = {
  id: "task",
  requesterId: "one",
  repoId: repo.id,
  tlaId: repo.tlaId,
  state: initialState(),
  result: null,
  options: {},
};
const publishedBranch = vi.fn<(id: string) => Promise<string | null>>(async () => null);
const pushedRequests = vi.fn<(id: string) => Promise<PushedRequest[]>>(async () => []);
const signal = new AbortController().signal;
const query = { state: "open" as const, scope: "repository" as const };
const asked = { state: "open" };
const item = (url: string): RepositoryRequests["items"][number] => ({
  number: 1,
  title: "Round totals",
  url,
  state: "open",
  draft: false,
  author: "ada",
  sourceBranch: "work",
  targetBranch: "main",
  createdAt: "2026-12-01",
  updatedAt: "2026-12-01",
  labels: [],
  comments: 0,
  approved: false,
  checks: null,
});
const page = (provider: "github" | "gitlab", home: string): RepositoryRequests => ({
  provider,
  url: home + "org/ledger/list",
  counts: { open: 2, merged: 0, closed: 0, all: 2 },
  items: [item(home + "org/ledger/1"), item("https://elsewhere.test/org/ledger/2")],
  next: null,
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  publishedBranch.mockReset().mockResolvedValue(null);
  pushedRequests.mockReset().mockResolvedValue([]);
});
const detail = (url: string): RepositoryRequestDetail => ({
  ...item(url),
  provider: "github",
  description: "Why",
  additions: 1,
  deletions: 0,
  files: 1,
  approvedBy: [],
  runs: [
    { name: "verify", status: "passed", url: "https://github.com/org/ledger/runs/1" },
    { name: "other", status: "failed", url: "https://elsewhere.test/run" },
  ],
  commits: [],
  notes: [],
});

it("keeps a chat's list to the branch it published and asks nothing before that", async () => {
  const list = vi
    .spyOn(github, "listGitHubRequests")
    .mockResolvedValue(page("github", "https://github.com/"));
  const getAccessibleRepo = vi.fn(async () => ({ ...repo, scmProvider: "github" }));
  const requests = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({ AF_PROFILE: "local" }),
  );
  const chat = { state: "all" as const, scope: "chat" as const };
  const talk = { ...task, options: { workflow: "conversation" as const } };
  expect(await requests.list(talk, chat, signal)).toEqual({
    provider: "github",
    url: "https://github.com/org/ledger/pulls",
    counts: { open: 0, merged: 0, closed: 0, all: 0 },
    items: [],
    next: null,
    chatBranch: null,
  });
  expect(publishedBranch).toHaveBeenCalledWith("task");
  expect(list).not.toHaveBeenCalled();
  // A task that is not a chat has no private publication to look up.
  await requests.list(task, chat, signal);
  expect(publishedBranch).toHaveBeenCalledOnce();

  publishedBranch.mockResolvedValue("work/round");
  expect(await requests.list(talk, chat, signal)).toMatchObject({ chatBranch: "work/round" });
  expect(list).toHaveBeenLastCalledWith(
    "org/ledger",
    { state: "all", branch: "work/round" },
    signal,
  );
  // The repository's list is not narrowed, and still says which branch is the chat's.
  expect(await requests.list(talk, query, signal)).toMatchObject({ chatBranch: "work/round" });
  expect(list.mock.lastCall?.[1]).toEqual({ state: "open", cursor: undefined });
  const result = {
    kind: "pull_request" as const,
    url: "u",
    number: 1,
    branch: "task/done",
    draft: false,
    reviewerRequested: null,
  };
  await requests.list({ ...task, result }, chat, signal);
  expect(list.mock.lastCall?.[1]).toMatchObject({ branch: "task/done" });
  await requests.list({ ...task, state: { ...initialState(), branch: "task/wip" } }, chat, signal);
  expect(list.mock.lastCall?.[1]).toMatchObject({ branch: "task/wip" });
});

it("shows one request with only links on the host that was asked", async () => {
  const read = vi
    .spyOn(github, "readGitHubRequest")
    .mockResolvedValue(detail("https://github.com/org/ledger/pull/1"));
  const getAccessibleRepo = vi.fn<() => Promise<Repo | null>>(async () => ({
    ...repo,
    scmProvider: "github",
  }));
  const requests = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({ AF_PROFILE: "local" }),
  );
  expect(await requests.read(task, 1, signal)).toMatchObject({
    number: 1,
    runs: [
      { name: "verify", url: "https://github.com/org/ledger/runs/1" },
      { name: "other", status: "failed" },
    ],
  });
  expect((await requests.read(task, 1, signal)).runs[1]).not.toHaveProperty("url");
  expect(read).toHaveBeenCalledWith("org/ledger", 1, signal);
  read.mockResolvedValue(detail("https://elsewhere.test/pull/1"));
  await expect(requests.read(task, 1, signal)).rejects.toMatchObject({ status: 404 });
  read.mockRejectedValue(new Error("gh: secret detail"));
  await expect(requests.read(task, 1, signal)).rejects.toMatchObject({
    status: 502,
    message: "GitHub did not show the pull request. Retry in a moment.",
  });
  getAccessibleRepo.mockResolvedValue(null);
  await expect(requests.read(task, 1, signal)).rejects.toMatchObject({ status: 404 });

  const mr = vi
    .spyOn(gitlab, "readGitLabRequest")
    .mockResolvedValue({ ...detail("https://code.test/org/ledger/-/merge_requests/1"), runs: [] });
  getAccessibleRepo.mockResolvedValue(repo);
  const token = vi.fn<(user: string) => Promise<string | null>>(async () => "personal");
  const signedIn = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({
      AF_GITLAB_SIGNIN: "true",
      GITLAB_TOKEN: "shared",
      AF_SCM_GITLAB_URL: "https://code.test",
    }),
    token,
  );
  expect((await signedIn.read(task, 7, signal)).number).toBe(1);
  expect(mr).toHaveBeenCalledWith(
    { url: "https://code.test", token: "personal" },
    "org/ledger",
    7,
    signal,
  );
  mr.mockRejectedValue(new Error("down"));
  await expect(signedIn.read(task, 7, signal)).rejects.toMatchObject({
    message: "GitLab did not show the merge request. Retry in a moment.",
  });
  token.mockResolvedValue(null);
  await expect(signedIn.read(task, 7, signal)).rejects.toMatchObject({ status: 409 });
  // Before anything is published a GitLab chat has an empty list on the project's own page.
  token.mockResolvedValue("personal");
  expect(await signedIn.list(task, { state: "all", scope: "chat" }, signal)).toMatchObject({
    url: "https://code.test/org/ledger/-/merge_requests",
    items: [],
  });
});

it("lists GitHub only through the local machine's own session", async () => {
  const list = vi
    .spyOn(github, "listGitHubRequests")
    .mockResolvedValue(page("github", "https://github.com/"));
  const hosted = { ...repo, scmProvider: "github" };
  const getAccessibleRepo = vi.fn(async () => hosted);
  const local = loadEnv({ AF_PROFILE: "local" });
  for (const env of [
    loadEnv({ AF_PROFILE: "cloud", AF_GITHUB_ENABLED: "true" }),
    { ...local, AF_GITHUB_ENABLED: false },
  ]) {
    const requests = taskRequests({ getAccessibleRepo, publishedBranch, pushedRequests }, env);
    expect(requests.provider(hosted)).toBeUndefined();
    await expect(requests.list(task, query, signal)).rejects.toMatchObject({ status: 404 });
  }
  const requests = taskRequests({ getAccessibleRepo, publishedBranch, pushedRequests }, local);
  expect(requests.provider(hosted)).toBe("github");
  expect(requests.provider({ scmProvider: "git" })).toBeUndefined();
  expect(requests.provider(repo)).toBeUndefined();
  expect(list).not.toHaveBeenCalled();
  // Only links on the host that was asked reach the browser.
  expect(await requests.list(task, query, signal)).toMatchObject({
    url: "https://github.com/org/ledger/list",
    items: [{ url: "https://github.com/org/ledger/1" }],
  });
  expect(list).toHaveBeenCalledWith("org/ledger", asked, signal);
  expect(getAccessibleRepo).toHaveBeenLastCalledWith("one", "repo");
  list.mockResolvedValue({ ...page("github", "https://github.com/"), url: "https://x.test/" });
  expect((await requests.list(task, query, signal)).url).toBe("https://github.com/");
  list.mockRejectedValue(new Error("gh: secret detail"));
  await expect(requests.list(task, query, signal)).rejects.toMatchObject({
    status: 502,
    code: "requests_unavailable",
    message: expect.not.stringContaining("secret") as string,
  });
});

it("reads GitLab with the caller's token and never falls back to the shared one", async () => {
  const list = vi
    .spyOn(gitlab, "listGitLabRequests")
    .mockResolvedValue(page("gitlab", "https://code.test/"));
  const getAccessibleRepo = vi.fn<() => Promise<Repo | null>>(async () => repo);
  const signedIn = loadEnv({
    AF_GITLAB_SIGNIN: "true",
    GITLAB_TOKEN: "shared",
    AF_SCM_GITLAB_URL: "https://code.test/",
  });
  const token = vi.fn<(user: string) => Promise<string | null>>(async () => "personal");
  const personal = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    signedIn,
    token,
  );
  expect(personal.provider(repo)).toBe("gitlab");
  expect(
    taskRequests({ getAccessibleRepo, publishedBranch, pushedRequests }, signedIn).provider(repo),
  ).toBeUndefined();
  expect(await personal.list(task, query, signal)).toMatchObject({
    provider: "gitlab",
    items: [{ url: "https://code.test/org/ledger/1" }],
  });
  expect(token).toHaveBeenCalledWith("one");
  expect(list).toHaveBeenLastCalledWith(
    { url: "https://code.test/", token: "personal" },
    "org/ledger",
    asked,
    signal,
  );
  token.mockResolvedValue(null);
  await expect(personal.list(task, query, signal)).rejects.toMatchObject({
    status: 409,
    code: "gitlab_disconnected",
  });
  expect(list).toHaveBeenCalledOnce();

  const shared = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({ GITLAB_TOKEN: "shared", AF_SCM_GITLAB_URL: "https://code.test" }),
  );
  await shared.list(task, query, signal);
  expect(list).toHaveBeenLastCalledWith(
    { url: "https://code.test", token: "shared" },
    "org/ledger",
    asked,
    signal,
  );
  list.mockRejectedValue(new Error("down"));
  await expect(shared.list(task, query, signal)).rejects.toMatchObject({
    status: 502,
    message: expect.stringContaining("GitLab") as string,
  });

  // Access is checked on every read, and a repository moved to another team is not the task's.
  getAccessibleRepo.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...repo, tlaId: "other" });
  await expect(shared.list(task, query, signal)).rejects.toMatchObject({ status: 404 });
  await expect(shared.list(task, query, signal)).rejects.toMatchObject({ status: 404 });
  await expect(shared.list({ ...task, repoId: null }, query, signal)).rejects.toMatchObject({
    status: 404,
  });
  const off = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({ AF_GITLAB_ENABLED: "false" }),
  );
  expect(off.provider(repo)).toBeUndefined();
});

const pushed = (number: number, changes: Partial<PushedRequest> = {}): PushedRequest => ({
  chatId: "chat-" + number,
  repoId: "repo",
  provider: "github",
  number,
  url: `https://github.com/org/ledger/pull/${number}`,
  title: "Opened as " + number,
  pushedAt: new Date("2026-12-25T10:00:00Z"),
  ...changes,
});
const status = (number: number, state: RequestStatus["state"] = "open"): RequestStatus => ({
  number,
  title: "Now " + number,
  url: `https://github.com/org/ledger/pull/${number}`,
  state,
  draft: false,
  checks: "running",
  additions: 42,
  deletions: 0,
});

it("tells what became of the requests chats pushed to, asking the host only when it may differ", async () => {
  vi.useFakeTimers({ now: new Date("2026-12-25T12:00:00Z") });
  const read = vi
    .spyOn(github, "githubRequestStatuses")
    .mockResolvedValue([status(1), status(2, "merged"), status(3, "closed")]);
  const getAccessibleRepo = vi.fn(async () => ({ ...repo, scmProvider: "github" }));
  const requests = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({ AF_PROFILE: "local" }),
  );
  expect(await requests.ofChats("one", signal)).toEqual({ requests: [] });
  expect(read).not.toHaveBeenCalled();

  // Two chats that pushed to the same request ask for it once.
  pushedRequests.mockResolvedValue([pushed(1), pushed(1, { chatId: "b" }), pushed(2), pushed(3)]);
  const { requests: told } = await requests.ofChats("one", signal);
  expect(told.map(({ chatId, state }) => [chatId, state])).toEqual([
    ["chat-1", "open"],
    ["b", "open"],
    ["chat-2", "merged"],
    ["chat-3", "closed"],
  ]);
  expect(told[0]).toMatchObject({ title: "Now 1", repository: "org/ledger", additions: 42 });
  expect(read.mock.calls.map((call) => call[1])).toEqual([[1, 2, 3]]);

  await requests.ofChats("one", signal);
  expect(read).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(20_000);
  await requests.ofChats("one", signal);
  expect(read.mock.lastCall?.[1]).toEqual([1]);
  vi.advanceTimersByTime(11 * 60_000);
  await requests.ofChats("one", signal);
  expect(read.mock.lastCall?.[1]).toEqual([1, 3]);
  // A push since then changes it, however recently it was read.
  pushedRequests.mockResolvedValue([pushed(1, { pushedAt: new Date(Date.now() + 1) })]);
  await requests.ofChats("one", signal);
  expect(read.mock.lastCall?.[1]).toEqual([1]);
  // What one person was told is not what another may see.
  read.mockResolvedValue([]);
  expect((await requests.ofChats("two", signal)).requests[0]?.state).toBeNull();
});

it("keeps a chat's own link when its host cannot be read", async () => {
  vi.useFakeTimers({ now: new Date("2026-12-25T12:00:00Z") });
  const read = vi
    .spyOn(gitlab, "gitlabRequestStatuses")
    .mockResolvedValueOnce([
      { ...status(7), url: "https://code.test/org/ledger/-/merge_requests/7" },
    ])
    .mockRejectedValue(new Error("down"));
  const getAccessibleRepo = vi.fn<() => Promise<Repo | null>>(async () => repo);
  const token = vi.fn<(user: string) => Promise<string | null>>(async () => "personal");
  const requests = taskRequests(
    { getAccessibleRepo, publishedBranch, pushedRequests },
    loadEnv({
      AF_GITLAB_SIGNIN: "true",
      GITLAB_TOKEN: "shared",
      AF_SCM_GITLAB_URL: "https://code.test",
    }),
    token,
  );
  const merge = (number: number) =>
    pushed(number, {
      provider: "gitlab",
      url: `https://code.test/org/ledger/-/merge_requests/${number}`,
    });
  pushedRequests.mockResolvedValue([merge(7), merge(8)]);
  const both = [
    { number: 7, state: "open", title: "Now 7", repository: "org/ledger" },
    { number: 8, state: null, title: "Opened as 8", repository: "org/ledger" },
  ];
  expect((await requests.ofChats("one", signal)).requests).toMatchObject(both);
  expect(read.mock.lastCall?.[0]).toEqual({ url: "https://code.test", token: "personal" });
  vi.advanceTimersByTime(60_000);
  expect((await requests.ofChats("one", signal)).requests).toMatchObject(both);
  expect(read).toHaveBeenCalledTimes(2);
  // Without a sign-in or access nothing is asked, least of all with the shared token.
  token.mockResolvedValue(null);
  expect((await requests.ofChats("one", signal)).requests).toMatchObject(both);
  getAccessibleRepo.mockResolvedValue(null);
  expect((await requests.ofChats("one", signal)).requests).toMatchObject(both);
  expect(read).toHaveBeenCalledTimes(2);
});

it.skipIf(!hasTestDatabase)(
  "serves a task's requests to its requester alone and says which host lists them",
  async () => {
    const catalog: FactoryConfig = {
      version: 1,
      defaults: { scmProvider: "gitlab" },
      users: [
        { email: "ada@example.com", name: "Ada", admin: false, scm: {} },
        { email: "root@example.com", name: "Root", admin: true, scm: {} },
      ],
      tlas: [
        {
          key: "PAY",
          name: "Payments",
          description: "",
          submission: "members",
          members: ["ada@example.com"],
          repos: [
            { name: "ledger", slug: "acme/ledger", description: "", aliases: [], readOnly: false },
          ],
        },
      ],
    };
    const list = vi
      .spyOn(gitlab, "listGitLabRequests")
      .mockResolvedValue(page("gitlab", "https://code.test/"));
    const db = await createTestDatabase();
    const env = loadEnv({ GITLAB_TOKEN: "shared", AF_SCM_GITLAB_URL: "https://code.test" });
    const options = { store: db.store, auth: createAuthProvider("token", db.store) };
    const app = await buildApp({ ...options, requests: taskRequests(db.store, env) });
    const plain = await buildApp(options);
    try {
      await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
      const clientFor = async (email: string, baseUrl: string) => {
        const user = await db.store.findUserByEmail(email);
        const token = generateToken();
        await db.store.createApiToken({ userId: user!.id, name: "t", tokenHash: hashToken(token) });
        return createClient({ baseUrl, token });
      };
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const ada = await clientFor("ada@example.com", baseUrl);
      const root = await clientFor("root@example.com", baseUrl);
      const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Round totals" });
      expect(task.requestsProvider).toBe("gitlab");
      expect((await ada.getTask(task.id)).requestsProvider).toBe("gitlab");
      expect(await ada.taskRequests(task.id, "merged", "abc")).toMatchObject({
        provider: "gitlab",
        counts: { open: 2 },
        items: [{ url: "https://code.test/org/ledger/1" }],
      });
      expect(list).toHaveBeenLastCalledWith(
        { url: "https://code.test", token: "shared" },
        "acme/ledger",
        { state: "merged", cursor: "abc" },
        expect.any(AbortSignal),
      );
      await ada.taskRequests(task.id);
      expect(list.mock.lastCall?.[2]).toEqual({ state: "open", cursor: undefined });
      expect(await db.store.publishedBranch(task.id)).toBeNull();
      // Nothing is published yet, so the chat's own list is empty without asking GitLab.
      expect(await ada.taskRequests(task.id, "all", undefined, "chat")).toMatchObject({
        items: [],
        chatBranch: null,
        url: "https://code.test/acme/ledger/-/merge_requests",
      });
      const read = vi.spyOn(gitlab, "readGitLabRequest").mockResolvedValue({
        ...detail("https://code.test/acme/ledger/-/merge_requests/14"),
        provider: "gitlab",
        runs: [],
      });
      expect(await ada.taskRequest(task.id, 14)).toMatchObject({ description: "Why" });
      expect(read).toHaveBeenLastCalledWith(
        { url: "https://code.test", token: "shared" },
        "acme/ledger",
        14,
        expect.any(AbortSignal),
      );
      const status = (promise: Promise<unknown>) =>
        promise.then(
          () => 200,
          (error: unknown) => (error instanceof ApiError ? error.status : 0),
        );
      // Another person's task is a missing one, for admins too.
      expect(await status(root.taskRequests(task.id))).toBe(404);
      expect(await status(root.taskRequest(task.id, 14))).toBe(404);
      expect(await status(ada.taskRequest(task.id, 0))).toBe(400);
      expect(await status(ada.taskRequests(task.id, "open", undefined, "mine" as "chat"))).toBe(
        400,
      );
      expect(read).toHaveBeenCalledOnce();
      expect(await status(ada.taskRequests(task.id, "everything" as "open"))).toBe(400);
      expect(await status(ada.taskRequests(task.id, "open", "not a cursor"))).toBe(400);
      expect(list).toHaveBeenCalledTimes(2);

      // A pull or merge request that a task ended with is its owner's to follow, and nobody else's.
      expect(await ada.chatRequests()).toEqual({ requests: [] });
      const statuses = vi.spyOn(gitlab, "gitlabRequestStatuses").mockResolvedValue([]);
      const url = "https://code.test/acme/ledger/-/merge_requests/14";
      const result = { kind: "pull_request", branch: "b", draft: false, reviewerRequested: null };
      await db.pool.query("UPDATE tasks SET result=$2 WHERE id=$1", [
        task.id,
        { ...result, url, number: 14 },
      ]);
      expect((await ada.chatRequests()).requests).toMatchObject([
        { chatId: task.id, provider: "gitlab", repository: "acme/ledger", number: 14, state: null },
      ]);
      expect(statuses.mock.lastCall?.slice(1, 3)).toEqual(["acme/ledger", [14]]);
      expect(await root.chatRequests()).toEqual({ requests: [] });

      const other = await clientFor("ada@example.com", await plain.listen({ port: 0 }));
      expect((await other.getTask(task.id)).requestsProvider).toBeUndefined();
      expect(await status(other.taskRequests(task.id))).toBe(404);
      expect(await other.chatRequests()).toEqual({ requests: [] });
      expect(await status(other.taskRequest(task.id, 14))).toBe(404);
    } finally {
      await app.close();
      await plain.close();
      await db.cleanup();
    }
  },
);
