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
  expect(await turn.select!(savedEntry)).toEqual(repo);
});

it("lets chats work in a project without push access where the person's own account reads it", async () => {
  const repo = { ...saved, scmProvider: "gitlab" as const, readOnly: true };
  const select = vi.fn(async () => repo);
  const entry = { provider: "gitlab" as const, slug: "team/other", readOnly: true };
  const inCatalog = { ...entry, slug: repo.slug, ref: { tla: repo.tlaKey, repo: repo.name } };
  for (const perUser of [true, false]) {
    const { turn } = setup(cloud, [repo], { gitlab: { select, recheck: async () => [], perUser } });
    expect(turn.takes!(entry)).toBe(perUser);
    expect(turn.takes!(inCatalog)).toBe(true);
    // Never found in this turn, so nothing says that they can read it.
    expect(await turn.select!(entry)).toBeUndefined();
    expect(await turn.select!(inCatalog)).toEqual(repo);
  }
  expect(select).not.toHaveBeenCalled();
  expect(setup(cloud).turn.takes!({ ...entry, provider: "github" })).toBe(false);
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
  const { turn } = setup(cloud, [repo], {
    gitlab: { select, recheck: async () => [], perUser: true },
  });
  expect(await turn.select!(entry)).toEqual(repo);
  expect(select).toHaveBeenCalledWith("owner", repo.slug, "chat");
});

it("offers a saved GitLab project for changes once its owner may push to it", async () => {
  const repo = { ...saved, scmProvider: "gitlab" as const, readOnly: true };
  const recheck = vi.fn(async (_user: string, ids: string[]) => ids);
  const gitlab = { select: async () => repo, recheck, perUser: true };
  const { turn } = setup(cloud, [repo], { gitlab });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([])),
  );
  expect((await turn.search(repo.name, 0)).repositories).toMatchObject([
    { slug: repo.slug, readOnly: false },
  ]);
  expect(recheck).toHaveBeenCalledWith("owner", [repo.id]);
  recheck.mockRejectedValueOnce(new Error("GitLab is down"));
  expect((await turn.search(repo.name, 0)).repositories[0]?.readOnly).toBe(true);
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

/** GitLab's answer to which of some projects a token can read. */
function gitlabAnswers(
  projects: Record<string, { path: string; push?: boolean; download?: boolean }>,
  meanwhile?: () => void,
) {
  const get = vi.fn<typeof fetch>(async (target, init) => {
    if (typeof target !== "string") throw new Error("Expected a URL");
    if (!target.endsWith("/api/graphql")) {
      const { pathname } = new URL(target);
      if (pathname.endsWith("/branches/main")) return Response.json({ commit: { id: sha } });
      return Response.json({ default_branch: "main" });
    }
    const { variables } = JSON.parse(init!.body as string) as { variables: { ids: string[] } };
    meanwhile?.();
    const nodes = variables.ids.flatMap((id) => {
      const known = projects[id.split("/").at(-1)!];
      if (!known) return [];
      const { path, push = false, download = true } = known;
      return {
        id,
        fullPath: path,
        archived: false,
        userPermissions: { downloadCode: download, pushCode: push },
      };
    });
    return Response.json({ data: { projects: { nodes } } });
  });
  vi.stubGlobal("fetch", get);
  return get;
}
const hosted = (hostId: string, slug: string, provider: "gitlab" | "github" = "gitlab") => ({
  provider,
  hostId,
  slug,
});

it("tells which listed GitLab projects a person can read, by their own token", async () => {
  const get = gitlabAnswers({
    1: { path: "org/ledger", push: true },
    2: { path: "org/moved", push: true },
    3: { path: "org/hidden", download: false },
    5: { path: "org/personal-token" },
  });
  const ledger = { ...saved, scmProvider: "gitlab" as const };
  const { turn, create } = setup(cloud, [ledger]);
  const listed = [
    hosted("1", "org/ledger"),
    hosted("2", "org/before"),
    hosted("3", "org/hidden"),
    hosted("4", "org/gone"),
    hosted("5", "org/odd"),
    hosted("6", "someone/tool", "github"),
  ];
  const [first, moved, ...others] = await turn.readable!(listed);
  // As in the catalog, with the restrictions it has there.
  expect(first).toEqual({
    provider: "gitlab",
    slug: "org/ledger",
    readOnly: true,
    ref: { tla: "PAY", repo: "Ledger" },
  });
  expect(moved).toEqual({ provider: "gitlab", slug: "org/moved", readOnly: false });
  expect(others).toEqual(Array(4).fill(undefined));
  for (const [, init] of get.mock.calls)
    expect(init).toMatchObject({
      redirect: "error",
      headers: { Authorization: "Bearer personal-token" },
    });

  // What was named can be opened, in this turn and by this person.
  expect((await turn.access(moved!).open()).revision.sha).toBe(sha);
  for (const other of [create("owner", signal), create("other", signal)])
    await expect(other.access(moved!).open()).rejects.toMatchObject({ code: "unavailable" });
  await expect(
    turn.access({ provider: "gitlab", slug: "org/hidden" }).open(),
  ).rejects.toMatchObject({ code: "unavailable" });
});

it("lists nothing as readable when that cannot be checked for the person", async () => {
  const listed = [hosted("1", "org/ledger")];
  const get = gitlabAnswers({ 1: { path: "org/ledger" } });
  const ledger = { ...saved, scmProvider: "gitlab" as const };
  const { create, token } = setup(cloud, [ledger]);
  // Somebody without a GitLab account here.
  await expect(create("other", signal).readable!(listed)).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(get).not.toHaveBeenCalled();
  // Another account in the middle of it.
  gitlabAnswers({ 1: { path: "org/ledger" } }, () => token.mockResolvedValue("another-token"));
  await expect(create("owner", signal).readable!(listed)).rejects.toMatchObject({
    code: "unavailable",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 503 })),
  );
  await expect(create("owner", signal).readable!(listed)).rejects.toThrow();
});

it("takes only the catalog as readable where all share one GitLab token", async () => {
  const get = gitlabAnswers({ 1: { path: "org/ledger" }, 2: { path: "org/other" } });
  const ledger = { ...saved, scmProvider: "gitlab" as const, readOnly: false };
  const shared = loadEnv({ GITLAB_TOKEN: "shared", AF_GITHUB_ENABLED: "true" });
  const { turn, create } = setup(shared, [ledger]);
  const listed = [
    hosted("1", "org/ledger"),
    hosted("2", "org/other"),
    hosted("3", "someone/tool", "github"),
  ];
  expect(await turn.readable!(listed)).toEqual([
    {
      provider: "gitlab",
      slug: "org/ledger",
      readOnly: false,
      ref: { tla: "PAY", repo: "Ledger" },
    },
    undefined,
    undefined,
  ]);
  expect(await create("other", signal).readable!(listed)).toEqual(Array(3).fill(undefined));
  expect(get).not.toHaveBeenCalled();
});

it("takes what this machine has indexed of GitHub as readable, and knows where it can push", async () => {
  const status = vi
    .spyOn(github.githubDirectory, "status")
    .mockResolvedValue({ login: "owner", projects: [project] });
  const listed = [hosted("1", project.slug, "github"), hosted("2", "org/api", "github")];
  const { turn } = setup(local);
  expect(await turn.readable!(listed)).toEqual([
    { provider: "github", slug: project.slug, readOnly: false },
    { provider: "github", slug: "org/api", readOnly: true },
  ]);
  status.mockRejectedValue(new Error("no gh"));
  expect((await turn.readable!(listed)).map((entry) => entry?.readOnly)).toEqual([true, true]);
});

it("has nothing on GitLab, and no failure, for someone who has not connected the plugin", async () => {
  const list = vi.fn(async () => [{ path: "org/web" }]);
  vi.spyOn(gitlab, "createGitLabDirectory").mockReturnValue({
    listProjects: list,
  } as unknown as gitlab.GitLabDirectory);
  const { create } = setup(loadEnv({ AF_GITLAB_PLUGIN: "true", GITLAB_TOKEN: "shared" }));
  const found = await create("stranger", signal).search("web", 0);
  expect(found.repositories).toEqual([]);
  expect(found.warning).toBeUndefined();
  // Never with the token that others share.
  expect(list).not.toHaveBeenCalled();
});

it("says that GitLab is not connected where the person has repositories on it", async () => {
  const { create, token } = setup(loadEnv({ AF_GITLAB_PLUGIN: "true" }), [
    { ...saved, scmProvider: "gitlab" },
  ]);
  token.mockResolvedValue(null);
  const turn = create("owner", signal);
  const { repositories, warning } = await turn.search("ledger", 0);
  expect(repositories).toHaveLength(1);
  expect(warning).toContain("GitLab is not connected");
  await expect(turn.access(repositories[0]!).open()).rejects.toMatchObject({
    code: "disconnected",
  });
  // An index that finds nothing would read as if there was nothing to find.
  await expect(turn.readable!([hosted("1", "org/ledger")])).rejects.toMatchObject({
    code: "disconnected",
  });
  expect(
    await turn.readable!([hosted("1", "org/ledger"), hosted("2", "org/api", "github")]),
  ).toEqual([undefined, undefined]);
});
