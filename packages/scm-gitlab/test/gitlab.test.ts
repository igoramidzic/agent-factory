import type { Publication } from "@af/core";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitLabScm, gitAuthEnv, projectPath, ScmError } from "../src";

const run = promisify(execFile);
const token = "glpat-secret-token";

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}
type Reply = { status?: number; json?: unknown; text?: string };

let root: string;
let origin: string;
let calls: Call[];
let routes: Record<string, Reply | ((call: Call) => Reply)>;

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd: dir });
  return stdout.trim();
}

const fakeFetch: typeof fetch = (input, init) => {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
  );
  const call: Call = {
    method: init?.method ?? "GET",
    path: `${url.pathname}${url.search}`,
    headers: (init?.headers ?? {}) as Record<string, string>,
    body:
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined,
  };
  calls.push(call);
  const route = routes[`${call.method} ${url.pathname}`];
  const reply =
    typeof route === "function"
      ? route(call)
      : (route ?? { status: 404, json: { message: "404 Not found" } });
  return Promise.resolve(
    new Response(reply.text ?? JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200 }),
  );
};

function scm(extra: Partial<Parameters<typeof createGitLabScm>[0]> = {}) {
  return createGitLabScm({
    url: "https://gitlab.example.com/",
    token,
    mode: "read-write",
    dataDir: path.join(root, "data"),
    gitUrlTemplate: `${root}/{slug}`,
    author: { name: "Factory", email: "factory@example.test" },
    fetchTtlMs: 0,
    fetch: fakeFetch,
    ...extra,
  });
}

const PROJECT = "/api/v4/projects/group%2Fsub%2Fapp";
const mr = (extra: Record<string, unknown> = {}) => ({
  iid: 7,
  web_url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7",
  title: "Add a thing",
  state: "opened",
  draft: false,
  source_branch: "agent-factory/one",
  target_branch: "trunk",
  sha: "abc123",
  source_project_id: 3,
  target_project_id: 3,
  author: { username: "igor" },
  reviewers: [],
  ...extra,
});

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "af-scm-gitlab-"));
  origin = path.join(root, "group", "sub", "app");
  await mkdir(origin, { recursive: true });
  await git(origin, "init", "--quiet", "--initial-branch=trunk");
  await git(origin, "config", "user.name", "fixture");
  await git(origin, "config", "user.email", "fixture@example.test");
  await writeFile(path.join(origin, "README.md"), "hello\n");
  await git(origin, "add", "-A");
  await git(origin, "commit", "--quiet", "-m", "first");
  calls = [];
  routes = {};
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("projectPath", () => {
  it("takes a project path or any clone URL of the project", () => {
    expect(projectPath("group/sub/app")).toBe("group/sub/app");
    expect(projectPath("https://gitlab.example.com/group/app.git")).toBe("group/app");
    expect(projectPath("git@gitlab.example.com:group/sub/app.git")).toBe("group/sub/app");
    expect(projectPath("ssh://git@gitlab.example.com:2222/group/app.git")).toBe("group/app");
    expect(
      projectPath(
        "https://host.example.com/gitlab/group/app.git",
        "https://host.example.com/gitlab",
      ),
    ).toBe("group/app");
  });

  it("refuses what is not a project", () => {
    expect(() => projectPath("app")).toThrow(/group\/name/);
    expect(() => projectPath("~/code/app")).toThrow(/scmProvider: git/);
  });
});

describe("gitAuthEnv", () => {
  it("scopes the token to the instance", () => {
    const env = gitAuthEnv("https://gitlab.example.com/", token);
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://gitlab.example.com/.extraheader");
    expect(env.GIT_CONFIG_VALUE_0).toBe(
      `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`,
    );
  });
});

describe("the GitLab adapter", () => {
  it("reads the project through the API, with the token", async () => {
    routes[`GET ${PROJECT}`] = {
      json: { default_branch: "trunk", visibility: "internal", description: null },
    };
    const provider = scm();
    expect(provider.id).toBe("gitlab");
    expect(provider.opensPullRequests).toBe(true);
    expect(await provider.getRepo("group/sub/app")).toEqual({
      defaultBranch: "trunk",
      isPrivate: true,
      description: "",
    });
    expect(calls[0]?.headers.Authorization).toBe(`Bearer ${token}`);
  });

  it("pushes a branch with git", async () => {
    const provider = scm();
    const baseSha = (await provider.getBranchHead("group/sub/app", "trunk"))!;
    expect(baseSha).toBe(await git(origin, "rev-parse", "HEAD"));
    const { commitSha } = await provider.publishBranch("group/sub/app", {
      baseSha,
      branch: "agent-factory/one",
      message: "Add a file",
      changes: [
        { path: "a.txt", kind: "upsert", mode: "100644", content: new TextEncoder().encode("a\n") },
      ],
    });
    expect(await git(origin, "rev-parse", "agent-factory/one")).toBe(commitSha);
    expect(calls).toEqual([]);
  });

  it("opens a merge request, as a draft when asked", async () => {
    routes[`GET ${PROJECT}/merge_requests`] = { json: [] };
    routes[`POST ${PROJECT}/merge_requests`] = { status: 201, json: mr({ draft: true }) };
    const opened = await scm().openPullRequest("group/sub/app", {
      head: "agent-factory/one",
      base: "trunk",
      title: "Add a thing",
      body: "Why.",
      draft: true,
    });
    expect(opened).toEqual({ number: 7, url: mr().web_url, authorLogin: "igor" });
    expect(calls[0]?.path).toContain("source_branch=agent-factory%2Fone");
    expect(calls[1]?.body).toEqual({
      source_branch: "agent-factory/one",
      target_branch: "trunk",
      title: "Draft: Add a thing",
      description: "Why.",
    });
  });

  it("returns the merge request that is already open for the branch", async () => {
    routes[`GET ${PROJECT}/merge_requests`] = { json: [mr()] };
    const opened = await scm().openPullRequest("group/sub/app", {
      head: "agent-factory/one",
      base: "trunk",
      title: "Add a thing",
      body: "",
      draft: false,
    });
    expect(opened.number).toBe(7);
    expect(calls).toHaveLength(1);
  });

  it("reads a merge request, and says null when there is none", async () => {
    routes[`GET ${PROJECT}/merge_requests/7`] = {
      json: mr({ state: "merged", source_project_id: 9 }),
    };
    const provider = scm();
    expect(await provider.getPullRequest("group/sub/app", 7)).toEqual({
      number: 7,
      url: mr().web_url,
      title: "Add a thing",
      state: "merged",
      draft: false,
      headBranch: "agent-factory/one",
      headSha: "abc123",
      baseBranch: "trunk",
      sameRepo: false,
      authorLogin: "igor",
    });
    expect(await provider.getPullRequest("group/sub/app", 8)).toBeNull();
  });

  it("keeps a draft a draft when its title changes", async () => {
    routes[`GET ${PROJECT}/merge_requests/7`] = { json: mr({ draft: true }) };
    routes[`PUT ${PROJECT}/merge_requests/7`] = { json: mr() };
    await scm().updatePullRequest("group/sub/app", 7, { title: "Better", body: "New" });
    expect(calls.at(-1)?.body).toEqual({ title: "Draft: Better", description: "New" });
  });

  it("asks for recent open requests within GitLab's page limit and flags forks", async () => {
    routes[`GET ${PROJECT}/merge_requests`] = { json: [mr({ source_project_id: 9 })] };
    const listed = await scm().listOpenPullRequests("group/sub/app", 500);
    expect(listed).toMatchObject([{ number: 7, sameRepo: false }]);
    const query = new URLSearchParams(calls[0]?.path.split("?")[1]);
    expect(Object.fromEntries(query)).toMatchObject({
      state: "opened",
      order_by: "updated_at",
      sort: "desc",
      per_page: "100",
    });
  });

  it("comments as a note", async () => {
    routes[`POST ${PROJECT}/merge_requests/7/notes`] = { status: 201, json: { id: 1 } };
    await scm().commentOnPullRequest("group/sub/app", 7, "Moved.");
    expect(calls[0]?.body).toEqual({ body: "Moved." });
  });

  describe("threads", () => {
    const refs = { base_sha: "base", start_sha: "start", head_sha: "head2" };
    const discussion = (id: string, noteId: number) => ({
      id,
      notes: [{ id: noteId, body: "x", system: false }],
    });

    it("lists discussions with their position and whether they are resolved", async () => {
      routes[`GET ${PROJECT}/merge_requests/7/discussions`] = {
        json: [
          {
            id: "d1",
            notes: [
              {
                id: 10,
                body: "Why this?",
                system: false,
                author: { username: "igor" },
                resolvable: true,
                resolved: false,
                position: {
                  new_path: "src/a.ts",
                  new_line: 4,
                  old_path: "src/a.ts",
                  old_line: null,
                },
              },
            ],
          },
          {
            id: "d2",
            individual_note: true,
            notes: [{ id: 11, body: "added 1 commit", system: true, author: { username: "bot" } }],
          },
        ],
      };
      const threads = await scm().threads!.list("group/sub/app", 7);
      expect(threads).toEqual([
        {
          id: "d1",
          position: { path: "src/a.ts", line: 4 },
          resolvable: true,
          resolved: false,
          notes: [{ id: 10, author: "igor", body: "Why this?", system: false }],
        },
        {
          id: "d2",
          position: null,
          resolvable: false,
          resolved: false,
          notes: [{ id: 11, author: "bot", body: "added 1 commit", system: true }],
        },
      ]);
      expect(calls[0]?.path).toContain("per_page=100");
    });

    it("waits for the new diff and starts a thread on the line", async () => {
      let looks = 0;
      routes[`GET ${PROJECT}/merge_requests/7`] = () => ({
        json: mr({ diff_refs: looks++ === 0 ? { ...refs, head_sha: "head1" } : refs }),
      });
      routes[`POST ${PROJECT}/merge_requests/7/discussions`] = {
        status: 201,
        json: discussion("d9", 90),
      };
      const posted = await scm({ sleep: async () => undefined }).threads!.start(
        "group/sub/app",
        7,
        {
          body: "Which one?",
          position: { path: "src/a.ts", line: 4, headSha: "head2" },
        },
      );
      expect(posted).toEqual({
        threadId: "d9",
        noteId: 90,
        url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7#note_90",
        positioned: true,
      });
      expect(calls.at(-1)?.body).toEqual({
        body: "Which one?",
        position: {
          position_type: "text",
          base_sha: "base",
          start_sha: "start",
          head_sha: "head2",
          old_path: "src/a.ts",
          new_path: "src/a.ts",
          new_line: 4,
        },
      });
    });

    it("starts the thread on the merge request when GitLab cannot place the line", async () => {
      routes[`GET ${PROJECT}/merge_requests/7`] = { json: mr({ diff_refs: refs }) };
      routes[`POST ${PROJECT}/merge_requests/7/discussions`] = (call) =>
        call.body?.position
          ? { status: 400, json: { message: { base: ["line_code can't be blank"] } } }
          : { status: 201, json: discussion("d3", 30) };
      const posted = await scm().threads!.start("group/sub/app", 7, {
        body: "Which one?",
        position: { path: "src/a.ts", line: 99, headSha: "head2" },
      });
      expect(posted.positioned).toBe(false);
      expect(calls.at(-1)?.body).toEqual({ body: "On `src/a.ts:99`:\n\nWhich one?" });
    });

    it("replies in a thread and resolves it", async () => {
      routes[`POST ${PROJECT}/merge_requests/7/discussions/d1/notes`] = {
        status: 201,
        json: { id: 12, body: "Done.", system: false },
      };
      routes[`PUT ${PROJECT}/merge_requests/7/discussions/d1`] = { json: discussion("d1", 10) };
      const provider = scm();
      expect(await provider.threads!.reply("group/sub/app", 7, "d1", "Done.")).toEqual({
        threadId: "d1",
        noteId: 12,
        url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7#note_12",
      });
      await provider.threads!.resolve("group/sub/app", 7, "d1");
      expect(
        calls.map((call) => `${call.method} ${call.body ? JSON.stringify(call.body) : ""}`),
      ).toEqual(['POST {"body":"Done."}', 'PUT {"resolved":true}']);
    });

    it("posts a single unpositioned note when the requested diff never arrives", async () => {
      routes[`GET ${PROJECT}/merge_requests/7`] = { json: mr({ diff_refs: refs }) };
      routes[`POST ${PROJECT}/merge_requests/7/discussions`] = { json: discussion("d3", 30) };
      const threads = scm({ sleep: async () => undefined }).threads!;
      const posted = await threads.start("group/sub/app", 7, {
        body: "Check this",
        position: { path: "src/a.ts", line: 9, headSha: "new-head" },
      });
      expect(posted.positioned).toBe(false);
      expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([
        { body: "On `src/a.ts:9`:\n\nCheck this" },
      ]);
    });

    it("does not risk a duplicate comment after a server error", async () => {
      routes[`GET ${PROJECT}/merge_requests/7`] = { json: mr({ diff_refs: refs }) };
      routes[`POST ${PROJECT}/merge_requests/7/discussions`] = { status: 502, text: "Bad gateway" };
      await expect(
        scm().threads!.start("group/sub/app", 7, {
          body: "Check this",
          position: { path: "src/a.ts", line: 9, headSha: refs.head_sha },
        }),
      ).rejects.toMatchObject({ status: 502 });
      expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    });
  });

  it("requests reviewers and reports the ones it could not", async () => {
    routes[`GET ${PROJECT}/merge_requests/7`] = {
      json: mr({ reviewers: [{ id: 1, username: "al" }] }),
    };
    routes["GET /api/v4/users"] = (call) => ({
      json: call.path.includes("username=bea")
        ? [{ id: 2, username: "bea" }]
        : call.path.includes("username=cy")
          ? [{ id: 3, username: "cy" }]
          : [],
    });
    routes[`PUT ${PROJECT}/merge_requests/7`] = (call) => ({
      // The instance accepts bea and silently drops cy.
      json: mr({
        reviewers: (call.body?.reviewer_ids as number[])
          .filter((id) => id !== 3)
          .map((id) => ({ id, username: "" })),
      }),
    });
    const result = await scm().requestReviewers("group/sub/app", 7, [
      "Igor",
      "bea",
      "cy",
      "nobody",
    ]);
    expect(result.requested).toEqual(["bea"]);
    expect(result.skipped.map((entry) => entry.login)).toEqual(["Igor", "cy", "nobody"]);
    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts[0]?.body).toEqual({ reviewer_ids: [1, 2] });
    expect(puts[1]?.body).toEqual({ reviewer_ids: [1, 2, 3] });
  });

  it("explains a refused token without repeating it", async () => {
    routes[`GET ${PROJECT}`] = { status: 401, json: { message: "401 Unauthorized" } };
    const error = (await scm()
      .getRepo("group/sub/app")
      .catch((e: unknown) => e)) as ScmError;
    expect(error).toBeInstanceOf(ScmError);
    expect(error.status).toBe(401);
    expect(error.message).toContain("api scope");
    expect(error.message).not.toContain(token);
  });

  it("distinguishes an ineligible reviewer from a service outage", async () => {
    routes[`GET ${PROJECT}/merge_requests/7`] = { json: mr() };
    routes["GET /api/v4/users"] = { json: [{ id: 5, username: "lee" }] };
    const update = `PUT ${PROJECT}/merge_requests/7`;
    routes[update] = { status: 400, json: { message: "not a member" } };
    const assign = () => scm().requestReviewers("group/sub/app", 7, ["lee"]);
    const result = await assign();
    expect(result.requested).toEqual([]);
    expect(result.skipped.map(({ login }) => login)).toEqual(["lee"]);
    expect(result.skipped[0]?.reason).toContain("not a member");
    routes[update] = { status: 503 };
    await expect(assign()).rejects.toMatchObject({ status: 503 });
  });

  it("explains a transport failure instead of treating it as a missing merge request", async () => {
    const cause = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    const failure = new TypeError("fetch failed", { cause });
    const provider = scm({
      fetch: async () => {
        throw failure;
      },
    });
    const lookup = provider.getPullRequest("group/sub/app", 7);
    await expect(lookup).rejects.toMatchObject({ name: "ScmError", cause: failure });
    await expect(lookup).rejects.toThrow(/ECONNREFUSED: connection refused/);
  });

  it("says so when the URL is not a GitLab API", async () => {
    routes[`GET ${PROJECT}`] = { text: "<html>Sign in</html>" };
    await expect(scm().getRepo("group/sub/app")).rejects.toThrow(/AF_SCM_GITLAB_URL/);
  });

  it("writes nothing in read-only mode", async () => {
    const provider = scm({ mode: "read-only" });
    expect(provider.canWrite).toBe(false);
    await expect(provider.commentOnPullRequest("group/sub/app", 7, "x")).rejects.toThrow(
      /read-only/,
    );
    expect(calls).toEqual([]);
  });
});

it("binds merge requests to the authorized GitLab account and approved public fields", async () => {
  const adapter = scm({ gitUrlTemplate: undefined }).publication!("group/sub/app");
  routes["GET /api/v4/user"] = { json: { username: "igor" } };
  routes["GET " + PROJECT] = {
    json: {
      path_with_namespace: "group/sub/app",
      permissions: { group_access: { access_level: 30 } },
    },
  };
  routes["GET " + PROJECT + "/merge_requests"] = { json: [mr({ description: "public" })] };
  routes["POST " + PROJECT + "/merge_requests"] = { json: mr() };
  expect(await adapter.identity()).toMatchObject({
    account: "igor",
    repository: "https://gitlab.example.com/group/sub/app",
  });
  expect(await adapter.requests!("agent-factory/one")).toMatchObject([
    { sameRepo: true, body: "public", number: 7 },
  ]);
  const action = {
    branch: "work",
    target: "trunk",
    request: { title: "Draft: Update", body: "public" },
  } as Publication;
  expect(await adapter.create!(action)).toBe("sent");
  expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
    {
      source_branch: "work",
      target_branch: "trunk",
      title: "Draft: Update",
      description: "public",
    },
  ]);
  routes["POST " + PROJECT + "/merge_requests"] = { status: 403 };
  expect(await adapter.create!(action)).toBe("rejected");
  routes["POST " + PROJECT + "/merge_requests"] = { status: 500 };
  await expect(adapter.create!(action)).rejects.toThrow();
  expect(() => scm().publication!("group/sub/app")).toThrow();
  routes["GET " + PROJECT] = { json: { path_with_namespace: "group/sub/app", permissions: {} } };
  await expect(adapter.identity()).rejects.toThrow();
});
