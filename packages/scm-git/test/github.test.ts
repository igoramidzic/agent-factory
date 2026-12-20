import type { Publication } from "@af/core";
import { beforeEach, expect, it, vi } from "vitest";
import { createGitHubScm, githubDirectory, openGitHubRepository } from "../src";

const { run } = vi.hoisted(() => ({
  run: vi.fn<(binary: string, args: string[], body: unknown) => unknown>(),
}));
vi.mock("node:child_process", () => ({
  execFile(
    binary: string,
    args: string[],
    _options: unknown,
    done: (error: Error | null, stdout: string, stderr: string) => void,
  ) {
    return {
      stdin: {
        on: vi.fn(),
        end(body?: string) {
          const result = run(binary, args, body && JSON.parse(body));
          if (typeof result === "number")
            done(new Error(), "", "gh: failure (HTTP " + result + ")");
          else done(null, JSON.stringify(result), "");
        },
      },
    };
  },
}));
const slug = "me/demo";
const scm = createGitHubScm({ dataDir: "unused" });
const input = { title: "test", body: "details", draft: true, head: "work/a", base: "main" };
const pr = {
  number: 3,
  html_url: "url",
  title: "test",
  state: "open",
  draft: true,
  user: { login: "me" },
  head: { ref: "work/a", sha: "hash", repo: { id: 1 } },
  base: { ref: "main", repo: { id: 1 } },
};
beforeEach(() => {
  run.mockReset();
});

it("uses the host git bundle for GitHub and rejects other hosts", async () => {
  expect(await scm.getCloneAccess(slug)).toMatchObject({
    url: "https://github.com/me/demo.git",
    headers: {},
  });
  expect((await scm.getCloneAccess(slug)).bundle).toBeTypeOf("function");
  expect(() => scm.getCloneAccess("https://example.org/x/y")).toThrow(/GitHub/);
  expect(() => scm.getBranchHead("me/..", "main")).toThrow(/GitHub/);
  expect(() => scm.getRepo("/tmp/path")).toThrow(/GitHub/);
});

it("creates a draft via stdin and reuses a matching PR even after a race", async () => {
  run.mockReturnValueOnce([]).mockReturnValueOnce(pr);
  expect(await scm.openPullRequest(slug, input)).toEqual({
    number: 3,
    url: "url",
    authorLogin: "me",
  });
  expect(run).toHaveBeenCalledWith(
    "gh",
    expect.arrayContaining(["POST", "repos/me/demo/pulls", "--input", "-"]),
    input,
  );
  expect(run.mock.calls[0]?.[1].at(-1)).toContain("head=me%3Awork%2Fa&base=main");
  run.mockReturnValueOnce([]).mockReturnValueOnce(422).mockReturnValueOnce([pr]);
  expect(await scm.openPullRequest(slug, input)).toMatchObject({ number: 3 });
  run.mockReturnValueOnce([pr]);
  await scm.openPullRequest(slug, input);
  expect(run).toHaveBeenCalledTimes(6);
});

it("distinguishes missing, inaccessible, merged and fork PRs", async () => {
  run
    .mockReturnValueOnce(404)
    .mockReturnValueOnce(403)
    .mockReturnValueOnce({ ...pr, merged_at: "today" })
    .mockReturnValueOnce([{ ...pr, head: { ...pr.head, repo: null } }]);
  expect(await scm.getPullRequest(slug, 3)).toBeNull();
  await expect(scm.getPullRequest(slug, 3)).rejects.toThrow(/403/);
  expect(await scm.getPullRequest(slug, 3)).toMatchObject({ state: "merged", sameRepo: true });
  expect(await scm.listOpenPullRequests(slug, 10)).toMatchObject([
    { sameRepo: false, headSha: "hash", draft: true },
  ]);
});

it("updates, comments and skips ineligible reviewers", async () => {
  run.mockReturnValue({});
  await scm.updatePullRequest(slug, 3, { title: "next" });
  await scm.commentOnPullRequest(slug, 3, "done");
  expect(run).toHaveBeenCalledWith(
    "gh",
    expect.arrayContaining(["PATCH", "repos/me/demo/pulls/3"]),
    { title: "next" },
  );
  expect(run).toHaveBeenCalledWith(
    "gh",
    expect.arrayContaining(["POST", "repos/me/demo/issues/3/comments"]),
    { body: "done" },
  );
  run.mockReturnValueOnce(422);
  expect(await scm.requestReviewers(slug, 3, ["me", "alice"])).toMatchObject({
    requested: ["alice"],
    skipped: [{ login: "me" }],
  });
});

it("blocks writes in read-only mode", async () => {
  const reader = createGitHubScm({ dataDir: "unused", mode: "read-only" });
  await expect(reader.openPullRequest(slug, input)).rejects.toThrow(/read-only/);
  await expect(reader.commentOnPullRequest(slug, 3, "no")).rejects.toThrow(/read-only/);
  expect(run).not.toHaveBeenCalled();
});

it("lists all GitHub pages and projects only picker fields", async () => {
  const item = {
    full_name: "me/demo",
    default_branch: "main",
    permissions: { push: true },
    archived: false,
    description: null,
    extra: "private",
  };
  run
    .mockReturnValueOnce({ login: "me" })
    .mockReturnValueOnce([[item], [{ ...item, full_name: "me/other", permissions: {} }]])
    .mockReturnValueOnce(item);
  const status = await githubDirectory.status();
  expect(status.login).toBe("me");
  expect(status.projects.map((p) => p.canPush)).toEqual([true, false]);
  expect(run.mock.calls[1]?.[1]).toContain("--paginate");
  expect(await githubDirectory.get("me/demo")).toEqual({
    slug: "me/demo",
    description: "",
    defaultBranch: "main",
    canPush: true,
    archived: false,
  });
});

it("reads a GitHub tree and regular blob with only fixed GET requests at the resolved head", async () => {
  const sha = "a".repeat(40),
    root = "b".repeat(40),
    src = "c".repeat(40),
    id = "d".repeat(40);
  const signal = new AbortController().signal;
  run
    .mockReturnValueOnce({ default_branch: "release/test" })
    .mockReturnValueOnce({ object: { sha } })
    .mockReturnValueOnce({ sha, tree: { sha: root } })
    .mockReturnValueOnce({ tree: [{ mode: "040000", path: "src", sha: src }], truncated: false })
    .mockReturnValueOnce({
      tree: [{ mode: "100644", path: "a.ts", sha: id, size: 3 }],
      truncated: true,
    })
    .mockReturnValueOnce({ sha: id, encoding: "base64", content: "YWJj", size: 3 })
    .mockReturnValueOnce({ sha: id, encoding: "base64", size: 9999999 });
  const snapshot = await openGitHubRepository(slug, undefined, signal);
  expect(snapshot.revision).toEqual({ provider: "github", ref: "release/test", sha });
  expect(await snapshot.tree("src", true)).toEqual({
    entries: [{ mode: "100644", path: "src/a.ts", id, size: 3 }],
    truncated: true,
  });
  expect((await snapshot.blob(id)).toString()).toEqual("abc");
  await expect(snapshot.blob(id)).rejects.toMatchObject({ code: "size" });
  expect(run.mock.calls.map(([, args]) => args.at(-1))).toEqual(
    [
      "",
      "/git/ref/heads/release/test",
      "/git/commits/" + sha,
      "/git/trees/" + root,
      "/git/trees/" + src + "?recursive=1",
      "/git/blobs/" + id,
      "/git/blobs/" + id,
    ].map((path) => "repos/" + slug + path),
  );
  for (const [binary, args, body] of run.mock.calls) {
    expect(binary).toBe("gh");
    expect(args.slice(0, -1)).toEqual(["api", "--hostname", "github.com", "--method", "GET"]);
    expect(body).toBeUndefined();
  }
  run
    .mockReturnValueOnce({ sha, tree: { sha: root } })
    .mockReturnValueOnce({ tree: [], truncated: false });
  const pinned = await openGitHubRepository(slug, sha, signal);
  await expect(pinned.tree("missing", false)).rejects.toMatchObject({ code: "missing" });
  run.mockReturnValueOnce({ sha: root });
  await expect(openGitHubRepository(slug, sha, signal)).rejects.toMatchObject({
    code: "unavailable",
  });
});

it("checks the publishing account and sends just the confirmed draft fields", async () => {
  const adapter = createGitHubScm({
    dataDir: "unused",
    author: { name: "Fixture", email: "test@example.test" },
  }).publication!(slug);
  run
    .mockReturnValueOnce({ login: "me" })
    .mockReturnValueOnce({ full_name: "ME/Demo", archived: false, permissions: { push: true } })
    .mockReturnValueOnce([{ ...pr, body: "details" }])
    .mockReturnValueOnce(pr);
  expect(await adapter.identity()).toMatchObject({
    account: "me",
    repository: "github.com/me/demo",
  });
  expect(await adapter.requests!(input.head)).toMatchObject([
    { number: 3, sameRepo: true, body: "details" },
  ]);
  const action = {
    branch: input.head,
    target: input.base,
    request: input,
  } as unknown as Publication;
  expect(await adapter.create!(action)).toBe("sent");
  expect(run.mock.calls.filter((c) => c[1].includes("POST")).map((c) => c[2])).toEqual([input]);
  run.mockReturnValueOnce(422);
  expect(await adapter.create!(action)).toBe("rejected");
  run.mockReturnValueOnce(500);
  await expect(adapter.create!(action)).rejects.toThrow();
  run
    .mockReturnValueOnce({ login: "me" })
    .mockReturnValueOnce({ full_name: slug, permissions: { push: false } });
  await expect(adapter.identity()).rejects.toThrow();
});
