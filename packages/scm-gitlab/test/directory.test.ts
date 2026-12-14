import { describe, expect, it } from "vitest";
import { createGitLabDirectory, ScmError } from "../src";

type Reply = { status?: number; json?: unknown };

function directory(routes: Record<string, Reply | ((url: URL) => Reply)>, seen: string[] = []) {
  return createGitLabDirectory({
    url: "https://gitlab.example.test/",
    token: "glpat-secret",
    fetch: (input) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      seen.push(`${url.pathname}${url.search}`);
      const route = routes[url.pathname];
      const reply = (typeof route === "function" ? route(url) : route) ?? {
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

  it("reads one project by its path, or says there is none", async () => {
    const gitlab = directory({
      "/api/v4/projects/team%2Fsub%2Fapi": { json: payload("team/sub/api", 30, null) },
    });
    expect((await gitlab.getProject("team/sub/api"))?.canPush).toBe(true);
    expect(await gitlab.getProject("team/nope")).toBeNull();
  });
});
