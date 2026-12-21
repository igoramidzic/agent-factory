import { ApiError, createClient } from "@af/client";
import { loadEnv, type FactoryConfig, type Repo, type RepositoryRequests } from "@af/core";
import { syncCatalog } from "@af/db";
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
const task = { requesterId: "one", repoId: repo.id, tlaId: repo.tlaId };
const signal = new AbortController().signal;
const query = { state: "open" as const };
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
afterEach(() => vi.restoreAllMocks());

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
    const requests = taskRequests({ getAccessibleRepo }, env);
    expect(requests.provider(hosted)).toBeUndefined();
    await expect(requests.list(task, query, signal)).rejects.toMatchObject({ status: 404 });
  }
  const requests = taskRequests({ getAccessibleRepo }, local);
  expect(requests.provider(hosted)).toBe("github");
  expect(requests.provider({ scmProvider: "git" })).toBeUndefined();
  expect(requests.provider(repo)).toBeUndefined();
  expect(list).not.toHaveBeenCalled();
  // Only links on the host that was asked reach the browser.
  expect(await requests.list(task, query, signal)).toMatchObject({
    url: "https://github.com/org/ledger/list",
    items: [{ url: "https://github.com/org/ledger/1" }],
  });
  expect(list).toHaveBeenCalledWith("org/ledger", query, signal);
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
  const personal = taskRequests({ getAccessibleRepo }, signedIn, token);
  expect(personal.provider(repo)).toBe("gitlab");
  expect(taskRequests({ getAccessibleRepo }, signedIn).provider(repo)).toBeUndefined();
  expect(await personal.list(task, query, signal)).toMatchObject({
    provider: "gitlab",
    items: [{ url: "https://code.test/org/ledger/1" }],
  });
  expect(token).toHaveBeenCalledWith("one");
  expect(list).toHaveBeenLastCalledWith(
    { url: "https://code.test/", token: "personal" },
    "org/ledger",
    query,
    signal,
  );
  token.mockResolvedValue(null);
  await expect(personal.list(task, query, signal)).rejects.toMatchObject({
    status: 409,
    code: "gitlab_disconnected",
  });
  expect(list).toHaveBeenCalledOnce();

  const shared = taskRequests(
    { getAccessibleRepo },
    loadEnv({ GITLAB_TOKEN: "shared", AF_SCM_GITLAB_URL: "https://code.test" }),
  );
  await shared.list(task, query, signal);
  expect(list).toHaveBeenLastCalledWith(
    { url: "https://code.test", token: "shared" },
    "org/ledger",
    query,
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
  const off = taskRequests({ getAccessibleRepo }, loadEnv({ AF_GITLAB_ENABLED: "false" }));
  expect(off.provider(repo)).toBeUndefined();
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
      expect(list.mock.lastCall?.[2]).toEqual({ state: "open" });
      const status = (promise: Promise<unknown>) =>
        promise.then(
          () => 200,
          (error: unknown) => (error instanceof ApiError ? error.status : 0),
        );
      // Another person's task is a missing one, for admins too.
      expect(await status(root.taskRequests(task.id))).toBe(404);
      expect(await status(ada.taskRequests(task.id, "everything" as "open"))).toBe(400);
      expect(await status(ada.taskRequests(task.id, "open", "not a cursor"))).toBe(400);
      expect(list).toHaveBeenCalledTimes(2);

      const other = await clientFor("ada@example.com", await plain.listen({ port: 0 }));
      expect((await other.getTask(task.id)).requestsProvider).toBeUndefined();
      expect(await status(other.taskRequests(task.id))).toBe(404);
    } finally {
      await app.close();
      await plain.close();
      await db.cleanup();
    }
  },
);
