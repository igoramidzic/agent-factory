import { describe, expect, it } from "vitest";
import { createGitLabDirectory, ScmError } from "../src";

type Reply = { status?: number; json?: unknown };

function directory(
  routes: Record<string, Reply | ((url: URL) => Reply)>,
  seen: string[] = [],
  instance = "https://gitlab.example.test/",
) {
  return createGitLabDirectory({
    url: instance,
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

describe("GitLab review discovery", () => {
  const instance = "https://gitlab.example.test/gitlab";
  const endpoint = "/gitlab/api/v4/merge_requests";
  const mr = (iid: number) => ({
    iid,
    web_url: `${instance}/group/sub/app/-/merge_requests/${iid}`,
    references: { full: `group/sub/app!${iid}` },
    title: "Fix the tests",
    state: "opened",
    source_branch: "test",
    target_branch: "main",
    source_project_id: 4,
    target_project_id: 4,
    author: { username: "igor" },
    updated_at: "2026-10-07T10:00:00Z",
    user_notes_count: 2,
  });

  it("uses one global query and only returns open local MRs with possible feedback", async () => {
    const seen: string[] = [];
    const { reviews } = directory(
      {
        [endpoint]: {
          json: [
            mr(1),
            { ...mr(2), state: "closed" },
            { ...mr(3), source_project_id: 5 },
            { ...mr(4), user_notes_count: 0 },
            { ...mr(5), user_notes_count: undefined, references: undefined },
            { ...mr(6), web_url: "https://other.test/gitlab/group/sub/app/-/merge_requests/6" },
            { ...mr(7), web_url: mr(8).web_url },
            { ...mr(9), references: { full: "other/app!9" } },
            { ...mr(10), author: null },
          ],
        },
      },
      seen,
      instance + "/",
    );
    const result = await reviews.listAuthored();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`${endpoint}?scope=created_by_me`);
    expect(seen[0]).toContain("state=opened");
    expect(seen[0]).toContain("non_archived=true");
    expect(seen[0]).toContain("order_by=updated_at&sort=desc");
    expect(result.map((request) => request.number)).toEqual([1, 5]);
    expect(result[0]).toMatchObject({
      project: "group/sub/app",
      authorLogin: "igor",
      updatedAt: mr(1).updated_at,
      url: mr(1).web_url,
    });
  });

  it("requests and verifies a named author when using a shared token", async () => {
    const seen: string[] = [];
    const { reviews } = directory(
      { [endpoint]: { json: [mr(1), { ...mr(2), author: { username: "other" } }] } },
      seen,
      instance,
    );
    expect(await reviews.listAuthored(" ")).toEqual([]);
    expect((await reviews.listAuthored("Igor")).map((item) => item.number)).toEqual([1]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("scope=all&author_username=Igor");
  });

  it("caps requests and de-duplicates a result that moved between pages", async () => {
    const seen: string[] = [];
    const { reviews } = directory(
      {
        [endpoint]: (url) => ({
          json: Array.from({ length: 100 }, (_, i) =>
            mr((url.searchParams.get("page") === "1" ? 1 : 100) + i),
          ),
        }),
      },
      seen,
      instance,
    );
    const requests = await reviews.listAuthored();
    expect(requests).toHaveLength(199);
    expect(requests.at(-1)?.number).toBe(199);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("per_page=100&page=2");
  });

  it("uses the same discussion mapping as the worker, with a two-page budget", async () => {
    const seen: string[] = [];
    const { reviews } = directory(
      {
        "/gitlab/api/v4/projects/group%2Fsub%2Fapp/merge_requests/7/discussions": (url) => ({
          json: Array.from({ length: 100 }, (_, i) => ({
            id: `${url.searchParams.get("page")}-${i}`,
            notes: [
              { id: i, body: "Check this", system: false, resolvable: true, resolved: false },
            ],
          })),
        }),
      },
      seen,
      instance,
    );
    const threads = await reviews.listThreads("group/sub/app", 7);
    expect(threads).toHaveLength(200);
    expect(threads.at(-1)).toMatchObject({ id: "2-99", resolvable: true, resolved: false });
    expect(seen).toHaveLength(2);
  });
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
