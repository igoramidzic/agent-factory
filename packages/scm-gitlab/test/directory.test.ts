import { describe, expect, it } from "vitest";
import { createGitLabDirectory, ScmError } from "../src";

type Reply = { status?: number; json?: unknown };

function directory(
  routes: Record<string, Reply | ((url: URL, init?: RequestInit) => Reply)>,
  seen: string[] = [],
  instance = "https://gitlab.example.test/",
  groups?: string[],
) {
  return createGitLabDirectory({
    groups,
    url: instance,
    token: "glpat-secret",
    fetch: (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      seen.push(`${url.pathname}${url.search}`);
      const route = routes[url.pathname];
      const reply = (typeof route === "function" ? route(url, init) : route) ?? {
        status: 404,
        json: { message: "404 Not found" },
      };
      return Promise.resolve(
        new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200 }),
      );
    },
  });
}

const payload = (path: string, project: number | null, group: number | null, extra = {}) => ({
  path_with_namespace: path,
  description: null,
  default_branch: "main",
  web_url: `https://gitlab.example.test/${path}`,
  permissions: {
    project_access: project === null ? null : { access_level: project },
    group_access: group === null ? null : { access_level: group },
  },
  ...extra,
});

describe("the GitLab directory", () => {
  it("says whose token it is and what scopes it has", async () => {
    const gitlab = directory({
      "/api/v4/user": {
        json: { id: 7, username: "igor", name: "Igor A", email: "igor@example.test" },
      },
      "/api/v4/personal_access_tokens/self": {
        json: { name: "factory", scopes: ["api"], expires_at: "2027-01-01" },
      },
    });
    expect(await gitlab.whoami()).toEqual({
      id: "7",
      login: "igor",
      name: "Igor A",
      email: "igor@example.test",
    });
    expect(await gitlab.tokenInfo()).toEqual({
      name: "factory",
      scopes: ["api"],
      expiresAt: "2027-01-01",
    });
  });

  it("has no token details where the instance does not give them, and throws on a refused token", async () => {
    expect(await directory({}).tokenInfo()).toBeNull();
    const refused = directory({
      "/api/v4/personal_access_tokens/self": { status: 401, json: { message: "401 Unauthorized" } },
    });
    await expect(refused.tokenInfo()).rejects.toBeInstanceOf(ScmError);
  });

  it("lists member projects with the higher of the project and group roles", async () => {
    const seen: string[] = [];
    const gitlab = directory(
      {
        "/api/v4/projects": (url) => ({
          json: url.searchParams.has("min_access_level")
            ? // Developer on team/shared comes through an invited group.
              [payload("team/api", 20, 40), payload("team/shared", 10, null)]
            : [
                payload("team/api", 20, 40),
                payload("team/docs", 20, null),
                payload("team/shared", 10, null),
                payload("team/old", 50, null, { archived: true, default_branch: null }),
              ],
        }),
      },
      seen,
    );
    const projects = await gitlab.listProjects({ search: " api " });
    expect(projects.map((entry) => [entry.path, entry.role, entry.canPush])).toEqual([
      ["team/api", "maintainer", true],
      ["team/docs", "reporter", false],
      ["team/shared", "developer", true],
      ["team/old", "owner", false],
    ]);
    expect(projects[3]?.defaultBranch).toBeNull();
    expect(seen.some((path) => path.includes("min_access_level=30"))).toBe(true);
    expect(seen[0]).toContain("membership=true");
    expect(seen[0]).toContain("search=api");
    expect(seen[0]).toContain("search_namespaces=true");
  });

  describe("with groups", () => {
    const others = (count: number) =>
      Array.from({ length: count }, (_, index) => payload(`other/p${index}`, 40, null));

    it("lists only projects under those groups, whatever GitLab returns", async () => {
      const gitlab = directory(
        {
          "/api/v4/projects": {
            json: [
              payload("Bank/api", 40, null),
              payload("bank/sub/web", 40, null),
              payload("bank-labs/api", 40, null),
              payload("me/bank", 40, null),
              payload("tools/cli", 40, null),
            ],
          },
        },
        [],
        undefined,
        ["bank", "tools"],
      );
      expect((await gitlab.listProjects()).map((entry) => entry.path)).toEqual([
        "Bank/api",
        "bank/sub/web",
        "tools/cli",
      ]);
    });

    it("reads on past pages of other projects, and asks GitLab for the group by name", async () => {
      const seen: string[] = [];
      const gitlab = directory(
        {
          "/api/v4/projects": (url) => ({
            json:
              url.searchParams.get("page") === "2"
                ? url.searchParams.has("min_access_level")
                  ? []
                  : [payload("org/bank/a", 10, null), payload("org/bank/b", 10, null)]
                : url.searchParams.has("min_access_level")
                  ? // The shorter Developer list reaches this project a page earlier.
                    [payload("org/bank/a", 10, null)]
                  : others(100),
          }),
        },
        seen,
        undefined,
        ["org/bank"],
      );
      const projects = await gitlab.listProjects({ afterId: 7, limit: 2 });
      expect(projects.map((entry) => [entry.path, entry.canPush])).toEqual([
        ["org/bank/a", true],
        ["org/bank/b", false],
      ]);
      expect(seen.every((path) => path.includes("search=bank&"))).toBe(true);
      expect(seen.every((path) => path.includes("id_after=7"))).toBe(true);
      await gitlab.listProjects({ search: "web" });
      expect(seen.at(-1)).toContain("search=web");
    });

    it("says so instead of returning a partial list when too many others match", async () => {
      const gitlab = directory({ "/api/v4/projects": { json: others(100) } }, [], undefined, [
        "bank",
      ]);
      await expect(gitlab.listProjects({ search: "p" })).rejects.toThrow("Narrow the search");
    });
  });

  it("checks effective Developer access for just the requested project", async () => {
    const seen: string[] = [];
    const shared = payload("team/sub/api", 10, null, { id: 42 });
    const gitlab = directory(
      {
        "/api/v4/projects/team%2Fsub%2Fapi": { json: shared },
        "/api/v4/projects": { json: [shared] },
      },
      seen,
    );
    expect(await gitlab.getProject("team/sub/api", { verifyDeveloper: true })).toMatchObject({
      role: "developer",
      canPush: true,
    });
    expect(seen).toHaveLength(2);
    expect(Object.fromEntries(new URL(seen[1]!, gitlab.url).searchParams)).toEqual({
      membership: "true",
      min_access_level: "30",
      id_after: "41",
      id_before: "43",
      per_page: "1",
    });
  });

  it("does not upgrade access for a different project, an empty result or a failed lookup", async () => {
    const project = payload("team/api", 20, null, { id: 42 });
    const lookup = (reply: Reply) =>
      directory({
        "/api/v4/projects/team%2Fapi": { json: project },
        "/api/v4/projects": reply,
      }).getProject("team/api", { verifyDeveloper: true });
    for (const json of [
      [],
      [{ ...project, id: 1 }],
      [{ ...project, path_with_namespace: "other/api" }],
      [{ ...project, archived: true }],
    ]) {
      expect(await lookup({ json })).toMatchObject({ canPush: false, role: "reporter" });
    }
    await expect(lookup({ status: 403 })).rejects.toMatchObject({ status: 403 });
  });

  it("skips the extra check for direct grants, archived projects and missing branches", async () => {
    const seen: string[] = [];
    for (const project of [
      payload("team/api", null, 30, { id: 42 }),
      payload("team/api", null, null, { id: 42, archived: true }),
      payload("team/api", null, null, { id: 42, default_branch: null }),
    ]) {
      await directory({ "/api/v4/projects/team%2Fapi": { json: project } }, seen).getProject(
        "team/api",
        { verifyDeveloper: true },
      );
    }
    expect(seen).toHaveLength(3);
  });

  it("reads one project by its path, or says there is none", async () => {
    const gitlab = directory({
      "/api/v4/projects/team%2Fsub%2Fapi": { json: payload("team/sub/api", 30, null) },
    });
    expect((await gitlab.getProject("team/sub/api"))?.canPush).toBe(true);
    expect(await gitlab.getProject("team/nope")).toBeNull();
  });
});
