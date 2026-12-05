import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createGitHubScm, ScmError } from "../src";
import { fakeFetch } from "./helpers";

const token = "ghp_secret_token";
const basic = (t: string) => `Basic ${Buffer.from(`x-access-token:${t}`).toString("base64")}`;

describe("clone access", () => {
  it("builds the github.com URL and basic auth header", async () => {
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write" });
    const access = await scm.getCloneAccess("acme/widgets");
    expect(access.url).toBe("https://github.com/acme/widgets.git");
    expect(access.headers).toEqual({ Authorization: basic(token) });
  });

  it("derives the web host from a GHES api url", async () => {
    const scm = createGitHubScm({
      auth: { kind: "token", token },
      mode: "read-only",
      apiUrl: "https://ghe.example.com/api/v3",
    });
    expect((await scm.getCloneAccess("acme/widgets")).url).toBe(
      "https://ghe.example.com/acme/widgets.git",
    );
  });
});

describe("slug validation", () => {
  it.each(["widgets", "a/b/c", "/b", "a/", "a b/c", "../x", "a/..", "a/b.git"])(
    "rejects %s",
    async (slug) => {
      const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write" });
      await expect(scm.getCloneAccess(slug)).rejects.toThrow(/Invalid repository slug/);
    },
  );
});

describe("reads", () => {
  it("getRepo and getBranchHead, with a clear missing-branch error", async () => {
    const { fetch } = fakeFetch({
      "GET /repos/acme/widgets": {
        json: { default_branch: "main", private: true, description: null },
      },
      "GET /repos/acme/widgets/branches/main": { json: { commit: { sha: "abc" } } },
    });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-only", fetch });
    expect(await scm.getRepo("acme/widgets")).toEqual({
      defaultBranch: "main",
      isPrivate: true,
      description: "",
    });
    expect(await scm.getBranchHead("acme/widgets", "main")).toBe("abc");
    const error = await scm.getBranchHead("acme/widgets", "nope").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScmError);
    expect((error as ScmError).status).toBe(404);
    expect((error as ScmError).message).toContain('Branch "nope"');
    expect((error as ScmError).message).not.toContain(token);
  });

  it("wraps API failures without leaking the token", async () => {
    const { fetch } = fakeFetch({
      "GET /repos/acme/widgets": { status: 403, json: { message: "Forbidden" } },
    });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write", fetch });
    const error = (await scm.getRepo("acme/widgets").catch((e: unknown) => e)) as ScmError;
    expect(error.status).toBe(403);
    expect(error.message).toContain("getRepo");
    expect(error.message).toContain("acme/widgets");
    expect(error.message).not.toContain(token);
  });
});

describe("publishBranch", () => {
  const input = {
    baseSha: "base1",
    branch: "af/task-1",
    message: "Change things",
    changes: [
      {
        path: "a.txt",
        kind: "upsert" as const,
        mode: "100644" as const,
        content: new TextEncoder().encode("hi"),
      },
      {
        path: "bin/run.sh",
        kind: "upsert" as const,
        mode: "100755" as const,
        content: new Uint8Array([0, 1, 2]),
      },
      { path: "old.txt", kind: "delete" as const },
    ],
  };
  let blobCount = 0;
  const routes = () => {
    blobCount = 0;
    return {
      "GET /repos/acme/widgets/git/commits/base1": {
        json: { sha: "base1", tree: { sha: "tree0" } },
      },
      "POST /repos/acme/widgets/git/blobs": () => ({
        status: 201,
        json: { sha: `blob${++blobCount}` },
      }),
      "POST /repos/acme/widgets/git/trees": { status: 201, json: { sha: "tree1" } },
      "POST /repos/acme/widgets/git/commits": { status: 201, json: { sha: "commit1" } },
    };
  };

  it("runs the Git Data API sequence and creates the ref", async () => {
    const { fetch, requests } = fakeFetch({
      ...routes(),
      "POST /repos/acme/widgets/git/refs": { status: 201, json: {} },
    });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write", fetch });
    expect(await scm.publishBranch("acme/widgets", input)).toEqual({ commitSha: "commit1" });

    const sequence = requests.map((r) => `${r.method} ${r.path}`);
    expect(sequence[0]).toBe("GET /repos/acme/widgets/git/commits/base1");
    expect(sequence.filter((s) => s.endsWith("/git/blobs"))).toHaveLength(2);
    expect(sequence.slice(-3)).toEqual([
      "POST /repos/acme/widgets/git/trees",
      "POST /repos/acme/widgets/git/commits",
      "POST /repos/acme/widgets/git/refs",
    ]);
    expect(requests.find((r) => r.path.endsWith("/blobs"))?.body).toEqual({
      content: Buffer.from("hi").toString("base64"),
      encoding: "base64",
    });
    expect(requests.find((r) => r.path.endsWith("/trees"))?.body).toEqual({
      base_tree: "tree0",
      tree: [
        { path: "a.txt", mode: "100644", type: "blob", sha: "blob1" },
        { path: "bin/run.sh", mode: "100755", type: "blob", sha: "blob2" },
        { path: "old.txt", mode: "100644", type: "blob", sha: null },
      ],
    });
    expect(
      requests.find((r) => r.path.endsWith("/git/commits") && r.method === "POST")?.body,
    ).toMatchObject({
      tree: "tree1",
      parents: ["base1"],
    });
    expect(requests.at(-1)?.body).toEqual({ ref: "refs/heads/af/task-1", sha: "commit1" });
  });

  it("force-updates the ref when it already exists", async () => {
    const { fetch, requests } = fakeFetch({
      ...routes(),
      "POST /repos/acme/widgets/git/refs": {
        status: 422,
        json: { message: "Reference already exists" },
      },
      "PATCH /repos/acme/widgets/git/refs/heads/af/task-1": { json: {} },
    });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write", fetch });
    expect((await scm.publishBranch("acme/widgets", input)).commitSha).toBe("commit1");
    const last = requests.at(-1);
    expect(last?.method).toBe("PATCH");
    expect(last?.body).toEqual({ sha: "commit1", force: true });
  });
});

describe("openPullRequest", () => {
  const pr = {
    number: 7,
    html_url: "https://github.com/acme/widgets/pull/7",
    user: { login: "bot" },
  };
  const args = { head: "af/t", base: "main", title: "T", body: "B", draft: true };

  it("returns the existing open PR instead of creating another", async () => {
    const { fetch, requests } = fakeFetch({ "GET /repos/acme/widgets/pulls": { json: [pr] } });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write", fetch });
    expect(await scm.openPullRequest("acme/widgets", args)).toEqual({
      number: 7,
      url: pr.html_url,
      authorLogin: "bot",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toContain("head=acme%3Aaf%2Ft");
  });

  it("creates a PR when none is open", async () => {
    const { fetch, requests } = fakeFetch({
      "GET /repos/acme/widgets/pulls": { json: [] },
      "POST /repos/acme/widgets/pulls": { status: 201, json: pr },
    });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write", fetch });
    expect((await scm.openPullRequest("acme/widgets", args)).number).toBe(7);
    expect(requests.at(-1)?.body).toEqual(args);
  });
});

describe("requestReviewers", () => {
  it("skips the author and reports 422s without throwing", async () => {
    const { fetch, requests } = fakeFetch({
      "GET /repos/acme/widgets/pulls/7": { json: { user: { login: "Bot" } } },
      "POST /repos/acme/widgets/pulls/7/requested_reviewers": (req) => {
        const [login] = (req.body as { reviewers: string[] }).reviewers;
        return login === "stranger"
          ? { status: 422, json: { message: "Reviews may only be requested from collaborators." } }
          : { status: 201, json: {} };
      },
    });
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-write", fetch });
    const result = await scm.requestReviewers("acme/widgets", 7, ["bot", "alice", "stranger"]);
    expect(result.requested).toEqual(["alice"]);
    expect(result.skipped).toEqual([
      { login: "bot", reason: "is the pull request author" },
      { login: "stranger", reason: "Reviews may only be requested from collaborators." },
    ]);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(2);
  });
});

describe("read-only mode", () => {
  it("refuses every write and does not touch the network", async () => {
    const { fetch, requests } = fakeFetch({});
    const scm = createGitHubScm({ auth: { kind: "token", token }, mode: "read-only", fetch });
    expect(scm.canWrite).toBe(false);
    await expect(
      scm.publishBranch("acme/widgets", { baseSha: "a", branch: "b", message: "m", changes: [] }),
    ).rejects.toThrow(/read-only/);
    await expect(
      scm.openPullRequest("acme/widgets", {
        head: "h",
        base: "b",
        title: "t",
        body: "",
        draft: false,
      }),
    ).rejects.toThrow(/read-only/);
    await expect(scm.requestReviewers("acme/widgets", 1, ["x"])).rejects.toThrow(/read-only/);
    expect(requests).toHaveLength(0);
  });
});

describe("app auth", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
  });

  it("scopes tokens to the repo and permission set, and caches them", async () => {
    const { fetch, requests } = fakeFetch({
      "GET /repos/acme/widgets/installation": { json: { id: 42 } },
      "POST /app/installations/42/access_tokens": (req) => {
        const perms = (req.body as { permissions: Record<string, string> }).permissions;
        return {
          status: 201,
          json: {
            token: perms.pull_requests ? "ghs_write" : "ghs_read",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            permissions: perms,
            repository_selection: "selected",
          },
        };
      },
      "GET /repos/acme/widgets": {
        json: { default_branch: "main", private: false, description: "" },
      },
      "GET /repos/acme/widgets/pulls": { json: [{ number: 1, html_url: "u", user: null }] },
    });
    const scm = createGitHubScm({
      auth: { kind: "app", appId: "123", privateKey },
      mode: "read-write",
      fetch,
    });

    const first = await scm.getCloneAccess("acme/widgets");
    expect(first.headers.Authorization).toBe(basic("ghs_read"));
    await scm.getCloneAccess("acme/widgets");
    await scm.openPullRequest("acme/widgets", {
      head: "h",
      base: "main",
      title: "t",
      body: "",
      draft: false,
    });

    const mints = requests.filter((r) => r.path.endsWith("/access_tokens"));
    expect(mints.map((m) => m.body)).toEqual([
      { repositories: ["widgets"], permissions: { contents: "read" } },
      { repositories: ["widgets"], permissions: { contents: "write", pull_requests: "write" } },
    ]);
    expect(requests.filter((r) => r.path.endsWith("/installation"))).toHaveLength(1);
    const pulls = requests.find((r) => r.path.startsWith("/repos/acme/widgets/pulls"));
    expect(pulls?.headers.authorization).toBe("token ghs_write");
  });
});
