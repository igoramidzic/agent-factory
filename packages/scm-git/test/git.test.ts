import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitScm, listGitBranches, openGitRepository, resolveRemoteUrl } from "../src";

const run = promisify(execFile);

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

describe("branches", () => {
  const { signal } = new AbortController();

  it("lists the latest commits first and finds others by part of their name", async () => {
    const at = async (name: string, date: string) => {
      const tree = await git(origin, "rev-parse", "HEAD^{tree}");
      const env = { ...process.env, GIT_COMMITTER_DATE: date };
      const { stdout } = await run("git", ["commit-tree", tree, "-m", name], { cwd: origin, env });
      await git(origin, "update-ref", "refs/heads/" + name, stdout.trim());
    };
    await at("feature/Old", "2001-01-01T00:00:00Z");
    await at("feature/new", "2002-01-01T00:00:00Z");
    // A chat could not start from these: one reads as a commit, and no request accepts the other.
    await at("a".repeat(40), "2003-01-01T00:00:00Z");
    await at("fix(api)", "2003-01-01T00:00:00Z");
    expect(await listGitBranches(origin, "", signal)).toEqual({
      default: "trunk",
      branches: ["trunk", "feature/new", "feature/Old"],
      more: false,
    });
    expect((await listGitBranches(origin, "old", signal)).branches).toEqual(["feature/Old"]);
  });

  it("says when there are more than it lists", async () => {
    const head = await git(origin, "rev-parse", "HEAD");
    for (let i = 0; i < 51; i++) await git(origin, "update-ref", "refs/heads/b" + i, head);
    const found = await listGitBranches(origin, "", signal);
    expect(found.branches).toHaveLength(50);
    expect(found.more).toBe(true);
  });
});

describe("snapshot", () => {
  const signal = new AbortController().signal;
  /** What a sandbox can see after it unpacked the snapshot. */
  async function unpack(pack: Uint8Array) {
    const box = path.join(root, "box");
    await rm(box, { recursive: true, force: true });
    await mkdir(box);
    await git(box, "init", "--quiet");
    await writeFile(path.join(box, "one.pack"), pack);
    await run("sh", ["-c", "git unpack-objects -q < one.pack"], { cwd: box });
    return box;
  }

  it("holds one commit and its files, without its history or other branches", async () => {
    const parent = await git(origin, "rev-parse", "HEAD");
    const sha = await commit({ "src/new.txt": "new\n" }, "second");
    await commit({ "later.txt": "later\n" }, "third");
    const box = await unpack(await scm().snapshot(origin, sha, signal));
    expect((await git(box, "ls-tree", "-r", "--name-only", sha)).split("\n")).toEqual([
      "README.md",
      "src/new.txt",
      "src/old.txt",
    ]);
    expect(await git(box, "show", sha + ":src/new.txt")).toBe("new");
    await expect(git(box, "cat-file", "-e", parent)).rejects.toThrow();
    expect(await git(box, "for-each-ref")).toBe("");
    // Nothing stays behind on this machine.
    expect(await readdir(dataDir)).toEqual([]);
  });

  it("works where git only opens bare repositories named explicitly", async () => {
    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
    };
    const sha = await git(origin, "rev-parse", "HEAD");
    expect((await scm({ env }).snapshot(origin, sha, signal)).byteLength).toBeGreaterThan(0);
  });

  it("takes only a full commit that the repository has, and stops when asked to", async () => {
    const sha = await git(origin, "rev-parse", "HEAD");
    await expect(scm().snapshot(origin, "--upload-pack=evil", signal)).rejects.toThrow();
    await expect(scm().snapshot(origin, "f".repeat(40), signal)).rejects.toThrow(/unavailable/);
    await expect(scm().snapshot(origin, sha, AbortSignal.abort())).rejects.toThrow(/abort/i);
    expect(await readdir(dataDir)).toEqual([]);
  });
});

it("says whether it may write", () => {
  expect(scm()).toMatchObject({ id: "git", canWrite: true });
  expect(scm({ mode: "read-only" }).canWrite).toBe(false);
});

it("pins local object reads across a moving branch", async () => {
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
    const adapter = createGitScm({ dataDir, git: fake }).publication(origin);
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
