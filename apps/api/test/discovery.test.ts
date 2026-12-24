import { afterEach, expect, it, vi } from "vitest";
import { loadEnv, type Env, type Repo } from "@af/core";
import * as github from "@af/scm-git";
import * as gitlab from "@af/scm-gitlab";
import { conversationDiscovery } from "../src/discovery";
import { conversationRepositories } from "../src/repositories";

const sha = "a".repeat(40);
const signal = new AbortController().signal;
const saved: Repo = {
  id: "one",
  tlaId: "team",
  tlaKey: "PAY",
  name: "Ledger",
  aliases: ["finance"],
  description: "Accounts",
  slug: "org/ledger",
  scmProvider: "github",
  defaultBranch: "next",
  readOnly: true,
};
const local = loadEnv({ AF_PROFILE: "local" });
const cloud = loadEnv({ AF_GITLAB_SIGNIN: "true", GITLAB_TOKEN: "shared" });
const project = {
  slug: "org/web",
  defaultBranch: "main",
  archived: false,
  canPush: true,
  description: "Portal",
};
const githubSnapshot = {
  revision: { provider: "github" as const, ref: "main", sha },
  tree: async () => ({ entries: [], truncated: false }),
  blob: async () => Buffer.from("data"),
};

function setup(
  env: Env,
  entries: Repo[] = [],
  connectors?: Parameters<typeof conversationDiscovery>[4],
) {
  const listReposForUser = vi.fn(async (id: string) => (id === "owner" ? entries : []));
  const getAccessibleRepo = vi.fn(
    async (id: string, repo: string) =>
      (await listReposForUser(id)).find((r) => repo === r.id) ?? null,
  );
  const token = vi.fn(async (user: string): Promise<string | null> =>
    user === "owner" ? "personal-token" : null,
  );
  const repositories = conversationRepositories({ getAccessibleRepo }, env, token);
  const create = conversationDiscovery({ listReposForUser }, env, repositories, token, connectors);
  return { create, turn: create("owner", signal), token, getAccessibleRepo };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("preserves catalog identities, aliases and branch overrides, enforcing access on each read", async () => {
  vi.spyOn(github.githubDirectory, "status").mockResolvedValue({
    login: "owner",
    projects: [
      { ...project, slug: "ORG/Ledger" },
      { ...project, slug: "team/other" },
    ],
  });
  const open = vi.spyOn(github, "openGitHubRepository").mockResolvedValue(githubSnapshot);
  const { turn, create, getAccessibleRepo } = setup(local, [
    saved,
    {
      ...saved,
      id: "two",
      name: "Other",
      aliases: [],
      scmProvider: "git",
      slug: "git@github.com:team/other.git",
    },
    { ...saved, name: "Omitted", scmProvider: "gitlab" },
    { ...saved, slug: "https://me:secret@example.org/repo.git", scmProvider: "git" },
  ]);
  expect((await turn.search("", 0)).repositories).toHaveLength(2);
  const { repositories } = await turn.search("finance", 0);
  expect(repositories).toEqual([
    {
      provider: "github",
      slug: saved.slug,
      ref: { tla: "PAY", repo: saved.name },
      readOnly: true,
      description: "Accounts",
    },
  ]);
  const candidate = repositories[0]!;
  await expect(create("other", signal).access(candidate, sha).open()).rejects.toMatchObject({
    code: "unavailable",
  });
  await expect(turn.access({ ...candidate, slug: "org/different" }).open()).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(open).not.toHaveBeenCalled();
  const access = turn.access(candidate);
  await access.open();
  expect(open).toHaveBeenLastCalledWith(saved.slug, "next", signal, expect.any(Function));
  await create("owner", signal).access(candidate, sha).open();
  expect(open).toHaveBeenLastCalledWith(saved.slug, sha, signal, expect.any(Function));
  getAccessibleRepo.mockResolvedValue(null);
  await expect(access.authorize()).rejects.toMatchObject({ code: "unavailable" });
});

it("inspects personal GitHub projects without saving, including read-only projects and exact citations", async () => {
  vi.spyOn(github.githubDirectory, "status").mockResolvedValue({
    login: "private-login",
    projects: [
      { ...project, canPush: false },
      { ...project, slug: "org/empty", defaultBranch: "" },
    ],
  });
  const lookup = vi.spyOn(github.githubDirectory, "get").mockResolvedValue(project);
  const open = vi.spyOn(github, "openGitHubRepository").mockResolvedValue(githubSnapshot);
  const entries: Repo[] = [];
  const { turn, create } = setup(local, entries);
  await expect(
    turn.access({ provider: "github", slug: project.slug }).open(),
  ).rejects.toMatchObject({ code: "unavailable" });
  expect(lookup).not.toHaveBeenCalled();
  const { repositories } = await turn.search("portal", 0);
  expect(repositories).toEqual([
    { provider: "github", slug: project.slug, readOnly: true, description: "Portal" },
  ]);
  const candidate = repositories[0]!;
  const access = turn.access(candidate);
  expect((await access.open()).revision.sha).toBe(sha);
  await access.authorize();
  expect(open).toHaveBeenLastCalledWith(project.slug, sha, signal, expect.any(Function));
  // The newly connected catalog entry must not break the earlier answer’s citation.
  entries.push({ ...saved, slug: project.slug });
  await create("owner", signal).access(candidate, sha).open();
  expect(open).toHaveBeenCalledTimes(3);
  expect(lookup).toHaveBeenCalledTimes(2);
  await expect(access.resolve("main")).rejects.toMatchObject({ code: "unavailable" });
  entries.pop();
  open.mockRejectedValueOnce(new Error("private details"));
  await expect(access.authorize()).rejects.toMatchObject({ code: "unavailable" });
  lookup.mockResolvedValue({ ...project, slug: "org/renamed" });
  await expect(turn.access(candidate, sha).open()).rejects.toMatchObject({ code: "unavailable" });
  await expect(turn.access(candidate, "main").open()).rejects.toMatchObject({
    code: "unavailable",
  });
});

it("never discovers with a shared GitLab token or cloud GitHub CLI and does not read arbitrary remotes", async () => {
  const githubStatus = vi.spyOn(github.githubDirectory, "status");
  const directory = vi.spyOn(gitlab, "createGitLabDirectory");
  const { turn, token } = setup(loadEnv({ GITLAB_TOKEN: "shared", AF_GITHUB_ENABLED: "true" }), [
    saved,
    { ...saved, scmProvider: "gitlab" },
    { ...saved, scmProvider: "git", slug: "/checkout" },
  ]);
  expect((await turn.search("", 0)).repositories.map((r) => r.provider)).toEqual(["gitlab", "git"]);
  for (const provider of ["github", "gitlab", "git"] as const)
    await expect(turn.access({ provider, slug: "me/other" }, sha).open()).rejects.toMatchObject({
      code: "unavailable",
    });
  expect(githubStatus).not.toHaveBeenCalled();
  expect(directory).not.toHaveBeenCalled();
  expect(token).not.toHaveBeenCalled();
});

it("lists GitLab memberships by default, pages by project ID, and stops on credential revocation", async () => {
  const { turn, token, create } = setup(cloud, [
    { ...saved, scmProvider: "git", slug: "https://gitlab.com/org/ledger.git" },
  ]);
  const get = vi.fn<typeof fetch>(async (target) => {
    if (typeof target !== "string") throw new Error("Expected a URL");
    const url = new URL(target);
    if (url.pathname.endsWith("/projects")) {
      if (url.searchParams.has("min_access_level")) return Response.json([]);
      const item = { default_branch: "main", path_with_namespace: saved.slug };
      return Response.json(
        url.searchParams.get("id_after") === "100"
          ? [{ ...item, id: 101, path_with_namespace: "alt/app", description: "personal-token" }]
          : Array.from({ length: 100 }, (_, i) => ({ ...item, id: i + 1 })),
      );
    }
    if (url.pathname.endsWith("/branches/main")) return Response.json({ commit: { id: sha } });
    if (url.pathname.endsWith("/commits/" + sha)) return Response.json({ id: sha });
    return Response.json({ default_branch: "main" });
  });
  vi.stubGlobal("fetch", get);
  const { repositories } = await turn.search("", 0);
  expect(repositories).toHaveLength(2);
  const candidate = repositories[1]!;
  expect(candidate).toEqual({ provider: "gitlab", slug: "alt/app", readOnly: true });
  expect(get.mock.calls[0]![0]).toContain("membership=true");
  const access = turn.access(candidate);
  await access.open();
  await access.authorize();
  await create("owner", signal).access(candidate, sha).open();
  expect(get.mock.calls.at(-1)![0]).toContain("alt%2Fapp/repository/commits/" + sha);
  for (const [, init] of get.mock.calls)
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer personal-token" },
    });
  get.mockClear();
  token.mockResolvedValue("new-token");
  await expect(access.authorize()).rejects.toMatchObject({ code: "unavailable" });
  token.mockResolvedValue(null);
  expect((await turn.search("app", 0)).warning).toContain("GitLab");
  await expect(turn.access(candidate).open()).rejects.toMatchObject({ code: "unavailable" });
  expect(get).not.toHaveBeenCalled();
});

it("bounds pages and output, removes sensitive descriptions and reports provider failures safely", async () => {
  const status = vi
    .spyOn(github.githubDirectory, "status")
    .mockRejectedValue(new Error("private diagnostics"));
  const { turn } = setup(
    local,
    Array.from({ length: 221 }, (_, i) => ({
      ...saved,
      slug: "org/repo" + i,
      name: "repo" + i,
      description: i === 0 ? "token: abcdefghijk" : "d".repeat(220),
    })),
  );
  const first = await turn.search("", 0);
  expect(first.more).toBe(true);
  expect(first.repositories).toHaveLength(20);
  expect(first.repositories[0]).not.toHaveProperty("description");
  expect(first.repositories[1]?.description).toHaveLength(160);
  expect((await turn.search("", 20)).repositories[0]?.slug).toBe("org/repo20");
  const last = await turn.search("", 200);
  expect(last.more).toBe(false);
  expect(last.warning).toContain("Narrow");
  expect(status).not.toHaveBeenCalled();
  expect(await turn.search("no match", 0)).toMatchObject({
    repositories: [],
    warning: "GitHub discovery is unavailable.",
  });
  await expect(turn.search("token: abcdefghijk", 0)).rejects.toMatchObject({ code: "blocked" });
  await expect(turn.search("", 220)).rejects.toMatchObject({ code: "limit" });
  await expect(turn.search("", 0)).rejects.toMatchObject({ code: "limit" });
});

it("rechecks GitHub access before registering a discovered target and respects saved restrictions", async () => {
  vi.spyOn(github.githubDirectory, "status").mockResolvedValue({
    login: "owner",
    projects: [project],
  });
  const get = vi
    .spyOn(github.githubDirectory, "get")
    .mockResolvedValueOnce({ ...project, canPush: false })
    .mockResolvedValue(project);
  const entries: Repo[] = [];
  const repo = { ...saved, name: project.slug, slug: project.slug, readOnly: false };
  const add = vi.fn(async () => {
    entries.push(repo);
    return { tla: repo.tlaKey, repo: repo.name };
  });
  const { turn } = setup(local, entries, { github: { add } });
  const candidate = { provider: "github" as const, slug: project.slug };
  expect(await turn.select!(candidate)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  const entry = (await turn.search("web", 0)).repositories[0]!;
  expect(await turn.select!(entry)).toBeUndefined();
  expect(add).not.toHaveBeenCalled();
  expect(await turn.select!(entry)).toEqual(repo);
  expect(add).toHaveBeenCalledWith("owner", project.slug);
  const savedEntry = (await turn.search("web", 0)).repositories[0]!;
  repo.readOnly = true;
  expect(await turn.select!(savedEntry)).toBeUndefined();
});

it("checks a saved GitLab target with the owner's connector and fails closed when unavailable", async () => {
  const repo = { ...saved, scmProvider: "gitlab" as const, readOnly: false };
  const select = vi.fn(async () => repo);
  const entry = {
    provider: "gitlab" as const,
    slug: repo.slug,
    ref: { tla: repo.tlaKey, repo: repo.name },
  };
  expect(await setup(cloud, [repo]).turn.select!(entry)).toBeUndefined();
  const { turn } = setup(cloud, [repo], { gitlab: { select } });
  expect(await turn.select!(entry)).toEqual(repo);
  expect(select).toHaveBeenCalledWith("owner", repo.slug);
});

it("reads multiple named GitLab projects visible outside memberships with the personal token", async () => {
  const { turn } = setup(cloud);
  const get = vi.fn<typeof fetch>(async (target) => {
    if (typeof target !== "string") throw new Error("Expected a URL");
    const url = new URL(target);
    if (url.pathname.endsWith("/projects")) {
      const name = url.searchParams.get("search");
      if (url.searchParams.has("membership") || url.searchParams.has("min_access_level"))
        return Response.json([]);
      return Response.json([
        { id: 1, default_branch: "main", path_with_namespace: "services/" + name },
      ]);
    }
    if (url.pathname.endsWith("/branches/main")) return Response.json({ commit: { id: sha } });
    return Response.json({ default_branch: "main" });
  });
  vi.stubGlobal("fetch", get);
  for (const name of ["services/ledger", "services/billing"]) {
    const { repositories } = await turn.search(name, 0);
    expect(repositories).toEqual([{ provider: "gitlab", slug: name, readOnly: true }]);
    const [entry] = repositories;
    expect((await turn.access(entry!).open()).revision.sha).toBe(sha);
    expect(await turn.select!(entry!)).toBeUndefined();
  }
  for (const [, init] of get.mock.calls)
    expect(init).toMatchObject({ headers: { Authorization: "Bearer personal-token" } });
});

it("finds only GitLab projects in the configured groups", async () => {
  const entry = (id: number, path: string) => ({
    id,
    path_with_namespace: path,
    default_branch: "main",
    web_url: `https://gitlab.com/${path}`,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([entry(1, "bank/app"), entry(2, "other/app")])),
  );
  const { turn } = setup({ ...cloud, AF_SCM_GITLAB_GROUPS: ["bank"] });
  expect((await turn.search("app", 0)).repositories.map((repo) => repo.slug)).toEqual(["bank/app"]);
});
