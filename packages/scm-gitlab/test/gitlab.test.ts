import type { Publication } from "@af/core";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitLabApi, createGitLabScm, gitAuthEnv, projectPath, ScmError } from "../src";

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

describe("the GitLab API", () => {
  const api = (extra: Partial<Parameters<typeof createGitLabApi>[0]> = {}) =>
    createGitLabApi({ url: "https://gitlab.example.com/", token, fetch: fakeFetch, ...extra });
  const read = (extra?: Parameters<typeof api>[0]) =>
    api(extra).request("access failed for group/sub/app", "GET", "/projects/group%2Fsub%2Fapp");

  it("sends the token, and explains a refused one without repeating it", async () => {
    routes[`GET ${PROJECT}`] = { json: { id: 1 } };
    expect(await read()).toEqual({ id: 1 });
    expect(calls[0]?.headers.Authorization).toBe(`Bearer ${token}`);

    routes[`GET ${PROJECT}`] = { status: 401, json: { message: "401 Unauthorized" } };
    const error = await read().catch((e: unknown) => e as ScmError);
    expect(error).toBeInstanceOf(ScmError);
    expect(error).toMatchObject({ status: 401 });
    expect((error as ScmError).message).toContain("api scope");
    expect((error as ScmError).message).not.toContain(token);
  });

  it("names the system's reason when GitLab cannot be reached", async () => {
    const cause = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    const failure = new TypeError("fetch failed", { cause });
    const lookup = read({ fetch: () => Promise.reject(failure) });
    await expect(lookup).rejects.toMatchObject({ name: "ScmError", cause: failure });
    await expect(lookup).rejects.toThrow(/ECONNREFUSED: connection refused/);
  });

  it("says so when the URL is not a GitLab API", async () => {
    routes[`GET ${PROJECT}`] = { text: "<html>Sign in</html>" };
    await expect(read()).rejects.toThrow(/AF_SCM_GITLAB_URL/);
  });
});

it("fetches a commit with git, without the API", async () => {
  const provider = scm();
  expect(provider).toMatchObject({ id: "gitlab", canWrite: true });
  const sha = await git(origin, "rev-parse", "HEAD");
  const signal = new AbortController().signal;
  for (const slug of ["group/sub/app", "https://gitlab.example.com/group/sub/app.git"])
    expect((await provider.snapshot(slug, sha, signal)).byteLength).toBeGreaterThan(0);
  expect(calls).toEqual([]);
});

it("tells merged merge requests and those from forks apart", async () => {
  const adapter = scm({ gitUrlTemplate: undefined }).publication("group/sub/app");
  routes[`GET ${PROJECT}/merge_requests`] = {
    json: [
      mr({ state: "merged" }),
      mr({ state: "locked", draft: undefined, work_in_progress: true }),
      mr({ source_project_id: 9 }),
    ],
  };
  expect(await adapter.requests!("agent-factory/one")).toMatchObject([
    { number: 7, state: "merged", sameRepo: true, headSha: "abc123", authorLogin: "igor" },
    { state: "closed", draft: true },
    { state: "open", draft: false, sameRepo: false },
  ]);
  expect(calls[0]?.path).toContain("source_branch=agent-factory%2Fone");
});

it("opens nothing in read-only mode", async () => {
  const provider = scm({ mode: "read-only", gitUrlTemplate: undefined });
  expect(provider.canWrite).toBe(false);
  const action = { branch: "work", target: "trunk", request: { title: "x", body: "" } };
  await expect(
    provider.publication("group/sub/app").create!(action as Publication),
  ).rejects.toThrow(/read-only/);
  expect(calls).toEqual([]);
});

it("binds merge requests to the authorized GitLab account and approved public fields", async () => {
  const adapter = scm({ gitUrlTemplate: undefined }).publication("group/sub/app");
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
  expect(() => scm().publication("group/sub/app")).toThrow();
  routes["GET " + PROJECT] = { json: { path_with_namespace: "group/sub/app", permissions: {} } };
  await expect(adapter.identity()).rejects.toThrow();
});
