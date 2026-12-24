import { afterEach, expect, it, vi } from "vitest";
import { initialState, loadEnv, readLimits, type Repo } from "@af/core";
import * as github from "@af/scm-git";
import * as gitlab from "@af/scm-gitlab";
import { conversationRepositories } from "../src/repositories";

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
  requesterId: "one",
  repoId: repo.id,
  tlaId: repo.tlaId,
  options: {},
  state: initialState(),
};
const signal = new AbortController().signal;
const sha = "a".repeat(40);
const id = "b".repeat(40);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps disabled providers silent and routes only local GitHub to the CLI", async () => {
  const gitlabOpen = vi.spyOn(gitlab, "openGitLabRepository");
  const githubOpen = vi.spyOn(github, "openGitHubRepository").mockResolvedValue({
    revision: { provider: "github", ref: "main", sha },
    blob: async () => Buffer.from("file"),
    tree: async () => ({ entries: [], truncated: false }),
  });
  const local = loadEnv({ AF_PROFILE: "local" });
  const cloud = loadEnv({ AF_PROFILE: "cloud", AF_GITHUB_ENABLED: "true" });
  const getAccessibleRepo = vi.fn(async () => repo);
  const open = (env: typeof local) =>
    conversationRepositories({ getAccessibleRepo }, env)(task, signal).open();
  await expect(open(local)).rejects.toMatchObject({ code: "unavailable" });
  getAccessibleRepo.mockResolvedValue({ ...repo, scmProvider: "github" });
  await expect(open(cloud)).rejects.toMatchObject({ code: "unavailable" });
  await expect(open({ ...local, AF_GITHUB_ENABLED: false })).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(githubOpen).not.toHaveBeenCalled();
  expect((await open(local)).revision.provider).toBe("github");
  expect(githubOpen).toHaveBeenCalledWith(repo.slug, "main", signal, expect.any(Function));
  const access = conversationRepositories({ getAccessibleRepo }, local)(task, signal);
  await access.resolve("release/next");
  expect(githubOpen).toHaveBeenCalledWith(repo.slug, "release/next", signal, expect.any(Function));
  expect(gitlabOpen).not.toHaveBeenCalled();
});

it("binds GitLab reads to the personal token and reauthorizes even on identical cached commits", async () => {
  const env = loadEnv({
    AF_GITLAB_SIGNIN: "true",
    GITLAB_TOKEN: "shared",
    AF_SCM_GITLAB_URL: "https://code.test",
  });
  const token = vi.fn<() => Promise<string | null>>().mockResolvedValue("personal");
  const getAccessibleRepo = vi.fn(async () => repo);
  const githubOpen = vi.spyOn(github, "openGitHubRepository");
  let head = sha;
  const get = vi.fn<typeof fetch>(async (target, options) => {
    expect(options?.method).toBe("GET");
    expect(options?.headers).toMatchObject({ Authorization: "Bearer personal" });
    if (typeof target !== "string") throw new Error("Unexpected URL");
    if (target.includes("/branches/main")) return Response.json({ commit: { id: head } });
    if (target.includes("/commits/")) return Response.json({ id: sha });
    if (target.includes("/tree?")) return Response.json([{ id, path: "readme", mode: "100644" }]);
    return new Response("file");
  });
  vi.stubGlobal("fetch", get);
  const access = conversationRepositories({ getAccessibleRepo }, env, token);
  const read = async (user = "one") => {
    const reader = access({ ...task, requesterId: user }, signal);
    const snapshot = await reader.open();
    await reader.authorize();
    await snapshot.tree("", false);
    await snapshot.blob(id);
    return reader;
  };
  await read();
  await read();
  expect(get).toHaveBeenCalledTimes(4); // The branch was checked twice, data fetched once.
  await read("two");
  expect(get).toHaveBeenCalledTimes(7);
  head = "c".repeat(40);
  const live = await read();
  expect(get).toHaveBeenCalledTimes(10);
  const recovery = await access(
    { ...task, state: { ...initialState(), baseBranch: "main", baseSha: sha } },
    signal,
  ).open();
  expect(recovery.revision).toEqual({ provider: "gitlab", ref: "main", sha });
  expect(get.mock.calls.at(-1)?.[0]).toContain("/commits/" + sha);
  getAccessibleRepo.mockResolvedValueOnce({ ...repo, slug: "changed/repo" });
  await expect(live.authorize()).rejects.toMatchObject({ code: "unavailable" });
  token.mockResolvedValue(null);
  await expect(live.authorize()).rejects.toMatchObject({ code: "unavailable" });
  await expect(read()).rejects.toMatchObject({ code: "unavailable" });
  expect(get).toHaveBeenCalledTimes(11);
  expect(githubOpen).not.toHaveBeenCalled();
});

it("keeps shared deployments scoped to their selected catalog entry and bounds cached objects", async () => {
  const env = loadEnv({ GITLAB_TOKEN: "shared" });
  const open = vi.spyOn(gitlab, "openGitLabRepository");
  const blob = vi.fn(async () => Buffer.from("data"));
  open.mockResolvedValue({
    revision: { provider: "gitlab", ref: "main", sha },
    tree: async () => ({ entries: [], truncated: false }),
    blob,
  });
  const access = conversationRepositories({ getAccessibleRepo: async () => repo }, env);
  await expect(access({ ...task, tlaId: "wrong" }, signal).open()).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(open).not.toHaveBeenCalled();
  const reader = await access(task, signal).open();
  expect(open).toHaveBeenCalledWith(
    { url: env.AF_SCM_GITLAB_URL, token: "shared" },
    repo.slug,
    "main",
    signal,
    expect.any(Function),
  );
  for (let i = 0; i < 129; i++) await reader.blob(String(i));
  await reader.blob("0");
  expect(blob).toHaveBeenCalledTimes(130);
});

it("bounds concurrent provider operations, accounts for each request and cancels queued reads", async () => {
  const env = loadEnv({ GITLAB_TOKEN: "shared" });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const get = vi.fn<typeof fetch>(async (url) => {
    if (typeof url === "string" && url.includes("/branches/"))
      return Response.json({ commit: { id: sha } });
    await hold;
    return new Response("ok");
  });
  vi.stubGlobal("fetch", get);
  const controller = new AbortController();
  const service = conversationRepositories({ getAccessibleRepo: async () => repo }, env);
  const reader = service(task, controller.signal);
  const opened = await reader.open();
  const keys = Array.from({ length: 6 }, (_, n) => String(n).repeat(40));
  const pending = Promise.allSettled(keys.map((k) => opened.blob(k)));
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(5));
  controller.abort();
  release();
  const results = await pending;
  expect(results.slice(4).every((r) => r.status === "rejected")).toBe(true);
  expect(get).toHaveBeenCalledTimes(5);
  const other = service({ ...task, requesterId: "another" }, signal);
  const fresh = await other.open();
  await fresh.blob(keys[0]!);
  await fresh.blob(keys[0]!);
  expect(other.metrics).toMatchObject({ cacheMisses: 1, cacheHits: 1 });
  for (let i = 0; i < readLimits.requests - 2; i++)
    await fresh.blob((i + 1).toString(16).padStart(40, "0"));
  await expect(fresh.blob(id)).rejects.toMatchObject({ code: "limit" });
  expect(other.metrics?.providerMs).toHaveLength(readLimits.requests);
  expect(get).toHaveBeenCalledTimes(readLimits.requests + 5);
});

it("partitions identical object IDs by repository and team for the same requester", async () => {
  const env = loadEnv({ GITLAB_TOKEN: "shared" });
  let selected = repo;
  const blob = vi.fn(async () => Buffer.from(selected.slug));
  vi.spyOn(gitlab, "openGitLabRepository").mockResolvedValue({
    revision: { provider: "gitlab", sha, ref: "main" },
    tree: async () => ({ entries: [], truncated: false }),
    blob,
  });
  const service = conversationRepositories({ getAccessibleRepo: async () => selected }, env);
  for (const next of [
    repo,
    { ...repo, id: "other", slug: "org/new" },
    { ...repo, tlaId: "other-team" },
  ]) {
    selected = next;
    const access = service({ ...task, repoId: next.id, tlaId: next.tlaId }, signal);
    const opened = await access.open();
    await access.authorize();
    expect((await opened.blob(id)).toString()).toBe(next.slug);
    await opened.blob(id);
    expect(access.metrics).toMatchObject({ cacheMisses: 1, cacheHits: 1 });
  }
  expect(blob).toHaveBeenCalledTimes(3);
});

it("skips the commit lookup for a pinned chat until a read misses the cache", async () => {
  const env = loadEnv({ AF_GITLAB_SIGNIN: "true", AF_SCM_GITLAB_URL: "https://code.test" });
  const token = vi.fn<() => Promise<string | null>>().mockResolvedValue("personal");
  let status = 200;
  const get = vi.fn<typeof fetch>(async (target) => {
    if (status !== 200) return new Response(null, { status });
    if (typeof target === "string" && target.includes("/commits/"))
      return Response.json({ id: sha });
    return new Response("file");
  });
  vi.stubGlobal("fetch", get);
  const service = conversationRepositories({ getAccessibleRepo: async () => repo }, env, token);
  const pinned = { ...task, state: { ...initialState(), baseBranch: "main", baseSha: sha } };
  const open = () => service(pinned, signal).open({ deferred: true });

  const first = await open();
  expect(first.revision).toEqual({ provider: "gitlab", ref: "main", sha });
  expect(get).not.toHaveBeenCalled();
  // The first real reads share one check of the commit.
  await Promise.all([first.blob(id), first.blob("c".repeat(40))]);
  expect(get).toHaveBeenCalledTimes(3);

  // A later turn reads the same file without contacting the code host.
  expect((await (await open()).blob(id)).toString()).toBe("file");
  expect(get).toHaveBeenCalledTimes(3);

  // One failed lookup does not fail the rest of the turn.
  const retried = await open();
  status = 503;
  await expect(retried.blob("e".repeat(40))).rejects.toMatchObject({ code: "unavailable" });
  status = 200;
  expect((await retried.blob("e".repeat(40))).toString()).toBe("file");

  // Lost access still blocks anything new, and signing out blocks the turn.
  status = 404;
  await expect((await open()).blob("d".repeat(40))).rejects.toMatchObject({ code: "unavailable" });
  await expect(service(pinned, signal).open()).rejects.toMatchObject({ code: "unavailable" });
  token.mockResolvedValue(null);
  await expect(open()).rejects.toMatchObject({ code: "unavailable" });
});

it("still resolves the branch when a deferred chat has no pinned commit", async () => {
  const open = vi.spyOn(gitlab, "openGitLabRepository").mockResolvedValue({
    revision: { provider: "gitlab", ref: "main", sha },
    tree: async () => ({ entries: [], truncated: false }),
    blob: async () => Buffer.from("data"),
  });
  const env = loadEnv({ GITLAB_TOKEN: "shared" });
  const service = conversationRepositories({ getAccessibleRepo: async () => repo }, env);
  expect((await service(task, signal).open({ deferred: true })).revision.sha).toBe(sha);
  expect(open).toHaveBeenCalledOnce();
});
