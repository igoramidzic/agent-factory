import { loadEnv, type GitLabPlugin, type Repo, type ScmAccount } from "@af/core";
import { afterEach, expect, it, vi } from "vitest";
import { chatGitLab } from "../src/gitlab-requests";

const site = "https://code.test";
const signal = new AbortController().signal;
const web = site + "/pay/ledger/-/merge_requests/14";
const node = {
  iid: "14",
  title: "Add retries",
  webUrl: web,
  draft: false,
  state: "opened",
  createdAt: "2026-12-25T09:00:00Z",
  updatedAt: "2026-12-26T09:00:00Z",
  sourceBranch: "retries",
  targetBranch: "main",
  author: { username: "sam" },
  labels: null,
  userNotesCount: 0,
  approved: true,
  headPipeline: { status: "FAILED" },
  project: { fullPath: "pay/ledger" },
};
const page = (...nodes: unknown[]) => ({
  count: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});
const counts = {
  open: { count: 1 },
  merged: { count: 0 },
  closed: { count: 0 },
  all: { count: 1 },
};
const project = { webUrl: site + "/pay/ledger", ...counts, mergeRequests: page(node) };
const mr = {
  iid: 14,
  title: node.title,
  web_url: web,
  state: "opened",
  description: null,
  source_branch: "retries",
  target_branch: "main",
  sha: "abc",
  source_project_id: 1,
  target_project_id: 1,
  author: { username: "sam" },
  head_pipeline: { id: 5, project_id: 1, sha: "abc", status: "failed" },
};
const root = "/api/v4/projects/pay%2Fledger/merge_requests/14";
const jobs = "/api/v4/projects/1/pipelines/5/jobs?include_retried=false&per_page=100";
const replies: Record<string, unknown> = {
  [root]: mr,
  [root + "/discussions?per_page=100&page=1"]: [],
  "/api/v4/user": { username: "ada" },
  [jobs]: [{ id: 9, name: "unit", status: "failed" }],
  "/api/v4/projects/1/jobs/9/trace": "$ pnpm test\nAssertionError: expected 2\n",
};

/** A GitLab that answers by path. A number is an HTTP status. */
function host(graphql: unknown, changes: Record<string, unknown> = {}) {
  const send = vi.fn(async (url: string, _init?: RequestInit) => {
    const path = url.replace(site, "");
    const reply = path === "/api/graphql" ? graphql : ({ ...replies, ...changes }[path] ?? 404);
    if (typeof reply === "number") return Response.json({ message: "secret" }, { status: reply });
    return typeof reply === "string"
      ? new Response(reply, { headers: { "content-type": "text/plain" } })
      : Response.json(reply);
  });
  vi.stubGlobal("fetch", send);
  return send;
}
afterEach(() => vi.unstubAllGlobals());

const account = (subject: string) => ({ subject }) as ScmAccount;
const settings = { AF_PROFILE: "local", AF_GITLAB_ENABLED: "true", AF_SCM_GITLAB_URL: site + "/" };
function connected({
  env = {},
  token = async () => "theirs",
  linked = async () => account("7"),
  repos = [],
}: {
  env?: Record<string, string>;
  token?: () => Promise<string | null>;
  linked?: () => Promise<ScmAccount | null>;
  repos?: Partial<Repo>[];
} = {}) {
  return chatGitLab(
    { getScmAccountForUser: linked, listReposForUser: async () => repos as Repo[] },
    loadEnv({ ...settings, AF_GITLAB_PLUGIN: "true", ...env }),
    token,
  );
}
async function opened(given?: Parameters<typeof connected>[0]) {
  const session = await connected(given)!.open("ada");
  return session as { plugin: GitLabPlugin; checkAccess: () => Promise<void> };
}
const ask = { project: "pay/ledger", role: "anyone", state: "open", cursor: null } as const;

it("reads only with the account of the person who asks", async () => {
  const send = host({ data: { project } });
  // A token that others share never stands in for a missing account.
  const shared = { GITLAB_TOKEN: "shared" };
  expect(await connected({ env: shared, token: async () => null })!.open("ada")).toEqual({
    plugin: "disconnected",
  });
  expect(connected({ env: { ...shared, AF_GITLAB_PLUGIN: "false" } })).toBeUndefined();
  expect(connected({ env: { AF_GITLAB_ENABLED: "false" } })).toBeUndefined();
  expect(send).not.toHaveBeenCalled();

  const { plugin } = await opened({ env: shared });
  expect(plugin.used).toBe(false);
  expect(await plugin.list(ask, signal)).toMatchObject({
    count: 1,
    items: [{ project: "pay/ledger", number: 14, url: web }],
  });
  expect(plugin.used).toBe(true);
  const [, init] = send.mock.calls[0]!;
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer theirs");
  expect(init?.redirect).toBe("error");
});

it("reads a merge request with its pipeline and why a job failed", async () => {
  host({ data: { project: { mergeRequest: node } } });
  const { plugin } = await opened();
  expect(await plugin.read("pay/ledger", 14, signal)).toMatchObject({
    detail: { author: "sam", approved: true, checks: "failed" },
    activity: { checks: [{ name: "unit", status: "failed" }] },
    jobsHidden: false,
    logs: [{ name: "unit", lines: ["$ pnpm test", "AssertionError: expected 2"] }],
  });
  // The pipeline of a fork can be hidden from someone who sees the request.
  host({ data: { project: { mergeRequest: node } } }, { [jobs]: 403 });
  expect(await plugin.read("pay/ledger", 14, signal)).toMatchObject({
    activity: { checks: [] },
    jobsHidden: true,
    logs: [],
  });
});

it("reads what a merge request changes", async () => {
  const version = { id: 3, head_commit_sha: "abc", state: "collected", real_size: "1" };
  const change = {
    old_path: "a.ts",
    new_path: "a.ts",
    new_file: true,
    diff: "@@ -0,0 +1 @@\n+one",
  };
  host(null, {
    [root + "/versions?per_page=1"]: [version],
    [root + "/versions/3"]: { ...version, diffs: [change] },
  });
  const { plugin } = await opened();
  expect(await plugin.changes("pay/ledger", 14, signal)).toMatchObject({
    head: "abc",
    partial: false,
    files: [{ newPath: "a.ts", status: "added", patch: change.diff }],
  });
  await expect(plugin.changes("pay/ledger", 15, signal)).rejects.toMatchObject({ code: "missing" });
  const limited = await opened({ env: { AF_SCM_GITLAB_GROUPS: "pay" } });
  await expect(limited.plugin.changes("home/notes", 1, signal)).rejects.toMatchObject({
    code: "uncovered",
  });
});

it.each([
  ["missing", { data: { project: null } }],
  ["missing", 403],
  ["disconnected", 401],
  ["unavailable", 500],
])("says that access is %s without GitLab's own words", async (code, graphql) => {
  host(graphql);
  const { plugin } = await opened();
  const failed = await plugin.list(ask, signal).catch((error: unknown) => error);
  expect(failed).toMatchObject({ code });
  expect(String(failed)).not.toContain("secret");
  await expect(plugin.read("pay/ledger", 14, signal)).rejects.toMatchObject({ code });
});

it("stops when the account is disconnected or replaced during a turn", async () => {
  host({ data: { project } });
  let subject: string | null = "7";
  const { plugin, checkAccess } = await opened({
    linked: async () => (subject ? account(subject) : null),
  });
  // Nothing was read yet, so nothing rests on the account.
  subject = null;
  await checkAccess();
  subject = "7";
  await plugin.list(ask, signal);
  await checkAccess();
  subject = "8";
  await expect(checkAccess()).rejects.toMatchObject({ code: "disconnected" });
  await expect(plugin.list(ask, signal)).rejects.toMatchObject({ code: "disconnected" });
});

it("keeps to the groups of the deployment and the person's catalog", async () => {
  const other = { ...node, project: { fullPath: "home/notes" } };
  const send = host({ data: { project, currentUser: { mergeRequests: page(node, other) } } });
  const env = { AF_SCM_GITLAB_GROUPS: "pay" };
  const { plugin } = await opened({ env });
  expect(await plugin.list({ ...ask, project: null, role: "author" }, signal)).toMatchObject({
    items: [{ project: "pay/ledger" }],
    leftOut: 1,
  });
  send.mockClear();
  const outside = { ...ask, project: "home/notes" };
  await expect(plugin.list(outside, signal)).rejects.toMatchObject({ code: "uncovered" });
  await expect(plugin.read("home/notes", 1, signal)).rejects.toMatchObject({ code: "uncovered" });
  expect(send).not.toHaveBeenCalled();

  const repos = [{ scmProvider: "gitlab", slug: site + "/home/notes.git" }];
  const saved = await opened({ env, repos });
  expect((await saved.plugin.list(outside, signal)).items).toHaveLength(1);
});

it("knows the projects of the chat's repositories", async () => {
  const session = await connected()!.open("ada", [
    { scmProvider: "gitlab", slug: site + "/pay/ledger.git" },
    { scmProvider: "github", slug: "pay/web" },
    { scmProvider: "gitlab", slug: "pay/api" },
  ]);
  expect((session!.plugin as GitLabPlugin).projects).toEqual(["pay/ledger", "pay/api"]);
});

it("offers nothing to connect where GitLab signs people in", async () => {
  const env = { AF_AUTH_PROVIDER: "token", AF_GITLAB_PLUGIN: "", AF_GITLAB_SIGNIN: "true" };
  expect(await connected({ env, token: async () => null })!.open("ada")).toBeUndefined();
  expect((await opened({ env })).plugin.used).toBe(false);
});
