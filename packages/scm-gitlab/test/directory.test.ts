import { pendingFeedback } from "@af/core";
import { describe, expect, it } from "vitest";
import { createGitLabDirectory, ScmError } from "../src";

type Reply = { status?: number; json?: unknown };

function directory(
  routes: Record<string, Reply | ((url: URL, init?: RequestInit) => Reply)>,
  seen: string[] = [],
  instance = "https://gitlab.example.test/",
) {
  return createGitLabDirectory({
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
    sha: "abc",
    source_project_id: 4,
    target_project_id: 4,
    author: { username: "igor" },
    updated_at: "2026-10-07T10:00:00Z",
    user_notes_count: 2,
  });

  it("keeps a regular standalone GitLab comment as pending feedback", async () => {
    const { reviews } = directory(
      {
        "/gitlab/api/v4/projects/group%2Fsub%2Fapp/merge_requests/7/discussions": {
          json: [
            {
              id: "one",
              individual_note: true,
              notes: [
                {
                  id: 42,
                  type: null,
                  system: false,
                  author: { username: "sam" },
                  body: "Please cover this.",
                  resolvable: false,
                },
              ],
            },
          ],
        },
      },
      [],
      instance,
    );
    const threads = await reviews.listThreads("group/sub/app", 7);
    expect(pendingFeedback(threads, ["igor"], 0)).toMatchObject([{ id: 42, author: "sam" }]);
  });

  it("uses one global query and flags open local MRs even without user comments", async () => {
    const seen: string[] = [];
    const { reviews } = directory(
      {
        [endpoint]: {
          json: [
            mr(1),
            { ...mr(2), state: "closed" },
            { ...mr(3), source_project_id: 5 },
            { ...mr(4), user_notes_count: 0, has_conflicts: true },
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
    expect(result.map((request) => request.number)).toEqual([1, 4, 5]);
    expect(result[1]).toMatchObject({ hasComments: false, hasConflicts: true });
    expect(result[2]).toMatchObject({ hasComments: true, hasConflicts: false });
    expect(result[0]).toMatchObject({
      project: "group/sub/app",
      authorLogin: "igor",
      updatedAt: mr(1).updated_at,
      url: mr(1).web_url,
    });
  });

  const project = "/gitlab/api/v4/projects/group%2Fsub%2Fapp";
  const single = `${project}/merge_requests/1`;
  const jobs = `${project}/pipelines/91/jobs`;
  const graphql = "/gitlab/api/graphql";
  const pipeline = { id: 91, sha: "abc", status: "failed", project_id: 4 };
  const current = { ...mr(1), head_pipeline: pipeline };
  const report = (nodes: unknown[], id = "gid://gitlab/Ci::Pipeline/91") => ({
    json: {
      data: {
        project: {
          pipeline: { id, sha: "abc", status: "FAILED", securityReportFindings: { nodes } },
        },
      },
    },
  });
  async function inspect(
    data: unknown,
    extra: Parameters<typeof directory>[0] = {},
    seen: string[] = [],
  ) {
    const { reviews } = directory(
      { [endpoint]: { json: [mr(1)] }, [single]: { json: data }, ...extra },
      seen,
      instance,
    );
    return reviews.inspect!((await reviews.listAuthored())[0]!);
  }

  it("rejects stale, closed, retargeted or unrelated requests before checking CI", async () => {
    for (const change of [
      { sha: "other" },
      { state: "merged" },
      { target_branch: "release" },
      { source_project_id: 5 },
      { author: { username: "other" } },
      { web_url: "https://other.test/group/sub/app/-/merge_requests/1" },
    ]) {
      const seen: string[] = [];
      expect(await inspect({ ...current, ...change }, {}, seen)).toBeNull();
      expect(seen).toHaveLength(2);
    }
  });

  it("recognizes conflicts independently and only queries a failed pipeline for this exact head", async () => {
    for (const change of [
      { sha: "previous" },
      { project_id: 10 },
      { status: "success" },
      { web_url: "https://other.test/group/sub/app/-/pipelines/91" },
    ]) {
      const seen: string[] = [];
      expect(
        await inspect(
          {
            ...current,
            detailed_merge_status: "conflict",
            head_pipeline: { ...pipeline, ...change },
          },
          {},
          seen,
        ),
      ).toEqual({ hasConflicts: true });
      expect(seen).toHaveLength(2);
    }
    expect(await inspect({ ...mr(1), detailed_merge_status: "ci_must_pass" })).toEqual({
      hasConflicts: false,
    });
  });

  it("reads only the failed head pipeline and keeps structured fix hints without raw evidence", async () => {
    const seen: string[] = [];
    let body: unknown;
    const result = await inspect(
      current,
      {
        [graphql]: (_, init) => {
          if (typeof init?.body === "string") body = JSON.parse(init.body);
          return report([
            { severity: "HIGH", state: "DISMISSED" },
            { severity: "LOW" },
            { severity: "CRITICAL", falsePositive: true },
            { severity: "HIGH", state: "RESOLVED" },
            {
              severity: "CRITICAL",
              state: "DETECTED",
              identifiers: [{ externalId: "CVE-2026-1234" }],
              location: {
                file: "pnpm-lock.yaml",
                dependency: { package: { name: "@test/example" }, version: "1.0.1" },
              },
              evidence: "private data",
              solution: "Upgrade to version 1.2.3. Run arbitrary commands.",
            },
          ]);
        },
      },
      seen,
    );
    expect(body).toMatchObject({
      variables: { project: "group/sub/app", id: "gid://gitlab/Ci::Pipeline/91" },
    });
    expect(seen).toHaveLength(3);
    expect(result?.security).toMatchObject({
      pipelineId: 91,
      url: `${instance}/group/sub/app/-/pipelines/91`,
      guidance:
        "Critical finding CVE-2026-1234 @test/example 1.0.1 in pnpm-lock.yaml (scanner suggested 1.2.3)",
    });
    expect(result?.security?.summary).toBe(result?.security?.guidance);
    expect(
      await inspect(current, {
        [graphql]: report([{ severity: "HIGH" }], "gid://gitlab/Ci::Pipeline/8"),
      }),
    ).toEqual({ hasConflicts: false });
  });

  it("falls back to explicit failed security checks when findings are restricted, without fetching logs", async () => {
    const failed = { status: "failed", failure_reason: "script_failure" };
    const unrelated = [
      { ...failed, name: "unit-tests" },
      { ...failed, name: "scale-out" },
      { ...failed, name: "dependency_scanning", allow_failure: true },
      { ...failed, name: "security-policy", failure_reason: "runner_system_failure" },
      { ...failed, name: "sast", pipeline: { ...pipeline, id: 5 } },
      { ...failed, name: "sast", pipeline: { ...pipeline, project_id: 5 } },
    ];
    expect(
      await inspect(current, { [graphql]: { status: 403 }, [jobs]: { json: unrelated } }),
    ).toEqual({ hasConflicts: false });
    for (const name of ["SCA", "SEA-scan", "high-vulnerability-gate", "dependency_scanning"]) {
      const seen: string[] = [];
      const result = await inspect(
        current,
        {
          [graphql]: { status: 403 },
          [jobs]: { json: [...unrelated, { ...failed, name }] },
        },
        seen,
      );
      expect(result?.security?.summary).toBe(`Security check “${name}” failed`);
      expect(seen.at(-1)).toBe(`${jobs}?scope=failed&per_page=100`);
      expect(seen).toHaveLength(4);
    }
    const reportJob = {
      ...failed,
      name: "gate",
      artifacts: [{ file_type: "dependency_scanning" }],
    };
    const withArtifact = await inspect(current, {
      [graphql]: report([]),
      [jobs]: { json: [reportJob] },
    });
    expect(withArtifact?.security?.summary).toBe("Security check “gate” failed");
    expect(await inspect({ ...current, has_conflicts: true })).toEqual({ hasConflicts: true });
    await expect(inspect(current, { [graphql]: { status: 429 } })).rejects.toMatchObject({
      status: 429,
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
      viaMembership: true,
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
