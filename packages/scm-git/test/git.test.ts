import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitScm, findReviewUrl, resolveRemoteUrl, openGitRepository } from "../src";

const run = promisify(execFile);
const encode = (text: string) => new TextEncoder().encode(text);

let root: string;
let origin: string;
let dataDir: string;

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd: dir });
  return stdout.trim();
}

async function commit(files: Record<string, string>, message: string): Promise<string> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(origin, name)), { recursive: true });
    await writeFile(path.join(origin, name), content);
  }
  await git(origin, "add", "-A");
  await git(origin, "commit", "--quiet", "-m", message);
  return git(origin, "rev-parse", "HEAD");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "af-scm-git-"));
  origin = path.join(root, "origin");
  dataDir = path.join(root, "data");
  await mkdir(origin);
  await git(origin, "init", "--quiet", "--initial-branch=trunk");
  await git(origin, "config", "user.name", "fixture");
  await git(origin, "config", "user.email", "fixture@example.test");
  await commit({ "README.md": "hello\n", "src/old.txt": "old\n" }, "first");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function scm(extra: Partial<Parameters<typeof createGitScm>[0]> = {}) {
  return createGitScm({
    dataDir,
    author: { name: "Factory", email: "factory@example.test" },
    fetchTtlMs: 0,
    ...extra,
  });
}

describe("resolveRemoteUrl", () => {
  it("uses URLs and paths as they are", () => {
    expect(resolveRemoteUrl("https://git.example.com/a/b.git")).toBe(
      "https://git.example.com/a/b.git",
    );
    expect(resolveRemoteUrl("git@git.example.com:a/b.git")).toBe("git@git.example.com:a/b.git");
    expect(resolveRemoteUrl("/srv/repos/b")).toBe("/srv/repos/b");
    expect(resolveRemoteUrl("./b", { baseDir: "/work" })).toBe(path.resolve("/work", "b"));
  });

  it("fills a template for anything else", () => {
    expect(
      resolveRemoteUrl("group/sub/name", { urlTemplate: "git@gitlab.example.com:{slug}.git" }),
    ).toBe("git@gitlab.example.com:group/sub/name.git");
  });

  it("says what to do when it cannot tell", () => {
    expect(() => resolveRemoteUrl("group/name")).toThrow(/AF_SCM_GIT_URL_TEMPLATE/);
  });
});

describe("findReviewUrl", () => {
  it("finds the page GitLab offers for a new branch", () => {
    const output = [
      "remote: ",
      "remote: To create a merge request for agent-factory/1234, visit:        ",
      "remote:   https://gitlab.example.com/group/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=agent-factory%2F1234        ",
      "remote: ",
      "To gitlab.example.com:group/app.git",
      " * [new branch]      abc -> agent-factory/1234",
    ].join("\n");
    expect(findReviewUrl(output)).toBe(
      "https://gitlab.example.com/group/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=agent-factory%2F1234",
    );
  });

  it("is undefined when the remote offered nothing", () => {
    expect(findReviewUrl("To /tmp/x\n * [new branch] a -> b")).toBeUndefined();
    expect(findReviewUrl("remote: see https://example.com/docs")).toBeUndefined();
  });
});

describe("the git adapter", () => {
  it("reads the default branch and branch heads through a mirror", async () => {
    const provider = scm();
    const head = await git(origin, "rev-parse", "HEAD");
    expect(provider.opensPullRequests).toBe(false);
    expect(await provider.getRepo(origin)).toMatchObject({ defaultBranch: "trunk" });
    expect(await provider.getBranchHead(origin, "trunk")).toBe(head);
    expect(await provider.getBranchHead(origin, "nope")).toBeNull();

    const next = await commit({ "README.md": "changed\n" }, "second");
    expect(await provider.getBranchHead(origin, "trunk")).toBe(next);
  });

  it("recovers when a remote with a broken HEAD gains a conventional default branch", async () => {
    const provider = scm();
    await git(origin, "symbolic-ref", "HEAD", "refs/heads/missing");
    await expect(provider.getRepo(origin)).rejects.toThrow(/defaultBranch/);
    await git(origin, "branch", "main", "trunk");
    expect(await provider.getRepo(origin)).toMatchObject({ defaultBranch: "main" });
  });

  it("refuses a missing follow-up parent before publishing anything", async () => {
    const provider = scm();
    const baseSha = await git(origin, "rev-parse", "HEAD");
    await expect(
      provider.publishBranch(origin, {
        branch: "af/update",
        baseSha,
        message: "Follow up",
        parents: ["f".repeat(40)],
        changes: [],
      }),
    ).rejects.toThrow(/not on the remote/);
    expect(await provider.getBranchHead(origin, "af/update")).toBeNull();
  });

  it("sends the configured push options, and its environment, with a push", async () => {
    await git(origin, "config", "receive.advertisePushOptions", "true");
    const seen = path.join(root, "seen");
    const hook = path.join(origin, ".git", "hooks", "pre-receive");
    await writeFile(hook, `#!/bin/sh\necho "$GIT_PUSH_OPTION_0" > "${seen}"\n`);
    await chmod(hook, 0o755);
    const publish = async (extra: Parameters<typeof scm>[0], branch: string) => {
      const provider = scm(extra);
      const baseSha = (await provider.getBranchHead(origin, "trunk"))!;
      await provider.publishBranch(origin, {
        baseSha,
        branch,
        message: "Options",
        changes: [{ path: "a.txt", kind: "upsert", mode: "100644", content: encode("a") }],
      });
      return (await readFile(seen, "utf8")).trim();
    };

    expect(await publish({ pushOptions: ["merge_request.create"] }, "agent-factory/a")).toBe(
      "merge_request.create",
    );
    // The environment reaches the git that pushes: here as configuration it reads.
    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "push.pushOption",
      GIT_CONFIG_VALUE_0: "from-env",
    };
    expect(await publish({ env }, "agent-factory/b")).toBe("from-env");
  });

  it("works where git only opens bare repositories named explicitly", async () => {
    // As with `git config --global safe.bareRepository explicit`.
    const saved = { ...process.env };
    Object.assign(process.env, {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
    });
    try {
      const provider = scm();
      const head = await git(origin, "rev-parse", "HEAD");
      expect(await provider.getBranchHead(origin, "trunk")).toBe(head);
      const { commitSha } = await provider.publishBranch(origin, {
        baseSha: head,
        branch: "agent-factory/explicit",
        message: "Explicit",
        changes: [{ path: "new.txt", kind: "upsert", mode: "100644", content: encode("new\n") }],
      });
      expect(await git(origin, "show", `${commitSha}:new.txt`)).toBe("new");
      const access = await provider.getCloneAccess(origin);
      expect((await access.bundle!()).byteLength).toBeGreaterThan(0);
    } finally {
      for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });

  it("finishes a mirror an earlier attempt left without a remote", async () => {
    const head = await git(origin, "rev-parse", "HEAD");
    const reposDir = path.join(dataDir, "repos");
    // Find the mirror's folder by letting the adapter make one, then undo its remote.
    await scm().getBranchHead(origin, "trunk");
    const [name] = (await run("ls", [reposDir])).stdout.trim().split("\n");
    await run("git", ["--git-dir", path.join(reposDir, name!), "remote", "remove", "origin"]);

    expect(await scm().getBranchHead(origin, "trunk")).toBe(head);
  });

  it("hands the repository over as a bundle with every branch", async () => {
    await git(origin, "branch", "feature/x");
    const provider = scm();
    await provider.getBranchHead(origin, "trunk");
    const access = await provider.getCloneAccess(origin);
    expect(access.url).toBe(origin);
    const bundle = path.join(root, "repo.bundle");
    await writeFile(bundle, await access.bundle!());
    const clone = path.join(root, "clone");
    await run("git", ["clone", "--quiet", bundle, clone]);
    const branches = await git(clone, "branch", "-r", "--format=%(refname:short)");
    expect(branches.split("\n").sort()).toEqual(["origin/feature/x", "origin/trunk"]);
  });

  it("publishes a new branch from file contents and moves it when asked again", async () => {
    const provider = scm();
    const baseSha = (await provider.getBranchHead(origin, "trunk"))!;
    const { commitSha } = await provider.publishBranch(origin, {
      baseSha,
      branch: "agent-factory/one",
      message: "Add a script\n\nBody line.",
      changes: [
        { path: "bin/run.sh", kind: "upsert", mode: "100755", content: encode("#!/bin/sh\n") },
        { path: 'docs/a "quoted" name.md', kind: "upsert", mode: "100644", content: encode("x") },
        { path: "src/old.txt", kind: "delete" },
      ],
    });

    expect(await git(origin, "rev-parse", "agent-factory/one")).toBe(commitSha);
    expect(await git(origin, "rev-parse", `${commitSha}^`)).toBe(baseSha);
    const tree = await git(origin, "ls-tree", "-r", commitSha);
    expect(tree).toContain("100755 blob");
    expect(tree).toContain("bin/run.sh");
    expect(tree).not.toContain("src/old.txt");
    expect(tree).toContain("README.md");
    expect(await git(origin, "show", `${commitSha}:docs/a "quoted" name.md`)).toBe("x");
    expect(await git(origin, "log", "-1", "--format=%an <%ae>|%s|%b", commitSha)).toBe(
      "Factory <factory@example.test>|Add a script|Body line.",
    );
    // The checkout of the remote is untouched.
    expect(await readFile(path.join(origin, "src/old.txt"), "utf8")).toBe("old\n");

    const again = await provider.publishBranch(origin, {
      baseSha,
      branch: "agent-factory/one",
      message: "Second attempt",
      changes: [{ path: "only.txt", kind: "upsert", mode: "100644", content: encode("y") }],
    });
    expect(await git(origin, "rev-parse", "agent-factory/one")).toBe(again.commitSha);
    expect(await git(origin, "rev-parse", `${again.commitSha}^`)).toBe(baseSha);
  });

  it("adds a commit to an existing branch, fast-forward only", async () => {
    const provider = scm();
    const baseSha = (await provider.getBranchHead(origin, "trunk"))!;
    const first = await provider.publishBranch(origin, {
      baseSha,
      branch: "agent-factory/two",
      message: "first",
      changes: [{ path: "a.txt", kind: "upsert", mode: "100644", content: encode("1") }],
    });
    const followUp = {
      baseSha,
      branch: "agent-factory/two",
      message: "follow-up",
      changes: [
        { path: "a.txt", kind: "upsert" as const, mode: "100644" as const, content: encode("2") },
      ],
      parents: [first.commitSha],
    };
    const second = await provider.publishBranch(origin, followUp);
    expect(await git(origin, "rev-parse", `${second.commitSha}^`)).toBe(first.commitSha);
    expect(await git(origin, "show", "agent-factory/two:a.txt")).toBe("2");

    // A different message forces a different SHA even in the same second.
    // Retrying the same tree and parents must still return the published commit.
    const repeated = await provider.publishBranch(origin, { ...followUp, message: "retry" });
    expect(repeated.commitSha).toBe(second.commitSha);

    // Someone else pushes to the branch: the stale follow-up is refused.
    await git(origin, "checkout", "--quiet", "agent-factory/two");
    const theirs = await commit({ "theirs.txt": "t\n" }, "a colleague's commit");
    await git(origin, "checkout", "--quiet", "trunk");
    await expect(
      provider.publishBranch(origin, {
        ...followUp,
        changes: [{ path: "a.txt", kind: "upsert", mode: "100644", content: encode("3") }],
      }),
    ).rejects.toThrow(/refused/);
    expect(await git(origin, "rev-parse", "agent-factory/two")).toBe(theirs);
  });

  it("passes on the page the remote offers for opening a merge request", async () => {
    const hook = path.join(origin, ".git", "hooks", "post-receive");
    await writeFile(
      hook,
      "#!/bin/sh\necho 'To create a merge request for the branch, visit:'\necho '  https://gitlab.example.test/g/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=b'\n",
    );
    await chmod(hook, 0o755);
    const provider = scm();
    const baseSha = (await provider.getBranchHead(origin, "trunk"))!;
    const published = await provider.publishBranch(origin, {
      baseSha,
      branch: "agent-factory/three",
      message: "x",
      changes: [{ path: "a.txt", kind: "upsert", mode: "100644", content: encode("1") }],
    });
    expect(published.reviewUrl).toBe(
      "https://gitlab.example.test/g/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=b",
    );
  });

  it("refuses to publish in read-only mode", async () => {
    const provider = scm({ mode: "read-only" });
    expect(provider.canWrite).toBe(false);
    const baseSha = (await provider.getBranchHead(origin, "trunk"))!;
    await expect(
      provider.publishBranch(origin, { baseSha, branch: "b", message: "m", changes: [] }),
    ).rejects.toThrow(/read-only/);
  });

  it("returns empty review data and explains unavailable writes on plain git", async () => {
    const provider = scm();
    expect(await provider.listOpenPullRequests(origin, 10)).toEqual([]);
    expect(await provider.getPullRequest(origin, 7)).toBeNull();
    const reviewers = await provider.requestReviewers(origin, 7, ["ada"]);
    expect(reviewers.requested).toEqual([]);
    expect(reviewers.skipped[0]?.login).toBe("ada");
    expect(reviewers.skipped[0]?.reason).toMatch(/opens no pull or merge requests/);
    await expect(provider.commentOnPullRequest(origin, 7, "Ready")).rejects.toThrow(
      /opens no pull or merge requests/,
    );
  });

  it("explains a remote it cannot reach", async () => {
    const provider = scm();
    await expect(provider.getRepo(path.join(root, "missing"))).rejects.toThrow(/git ls-remote/);
  });
});

describe("one mirror, two adapters", () => {
  it("lets two adapters over the same data directory use a new mirror at once", async () => {
    // One per person with GitLab sign-in: separate adapters, the same mirrors on disk.
    const results = await Promise.allSettled(
      [scm(), scm(), scm(), scm()].map((adapter) => adapter.getBranchHead(origin, "trunk")),
    );
    const head = await git(origin, "rev-parse", "HEAD");
    expect(
      results.map((result) =>
        result.status === "fulfilled" ? result.value : String(result.reason),
      ),
    ).toEqual([head, head, head, head]);
  });
});

it("pins local object reads across a moving branch without creating a mirror", async () => {
  const signal = new AbortController().signal;
  const reader = await openGitRepository(origin, undefined, signal);
  const sha = git(origin, "rev-parse", "HEAD");
  expect(reader.revision).toEqual({ provider: "git", ref: "trunk", sha: await sha });
  await commit({ "src/old.txt": "changed\n" }, "head moved");
  const { entries } = await reader.tree("", true);
  const file = entries.find((e) => e.path === "src/old.txt")!;
  expect(file).toMatchObject({ mode: "100644", size: 4 });
  expect((await reader.blob(file.id)).toString()).toEqual("old\n");
  const pinned = await openGitRepository("file://" + origin, await sha, signal);
  expect((await pinned.tree("src", false)).entries).toEqual([file]);
  await expect(
    openGitRepository("git@example.test:org/repo", undefined, signal),
  ).rejects.toMatchObject({ code: "unsupported" });
  await expect(openGitRepository(origin, "--help", signal)).rejects.toThrow();
});

it("asks for a branch head again when the host does not answer, but not when it refuses", async () => {
  const count = path.join(root, "count");
  const fake = path.join(root, "flaky-git");
  const head = async (failures: number, message: string) => {
    await writeFile(count, "");
    await writeFile(
      fake,
      `#!/bin/sh
echo x >> "${count}"
if [ $(wc -l < "${count}") -le ${failures} ]; then echo "fatal: ${message}" >&2; exit 128; fi
exec git "$@"
`,
    );
    await chmod(fake, 0o755);
    const adapter = createGitScm({ dataDir, git: fake }).publication!(origin);
    return adapter.head("trunk");
  };
  const calls = async () => (await readFile(count, "utf8")).trim().split("\n").length;
  expect(await head(1, "Could not resolve host: example.test")).toBe(
    await git(origin, "rev-parse", "HEAD"),
  );
  expect(await calls()).toBe(2);
  await expect(head(9, "Authentication failed")).rejects.toThrow(/Cannot inspect remote/);
  expect(await calls()).toBe(1);
});
