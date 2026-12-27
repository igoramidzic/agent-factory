import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitToFixture, createGitFixture } from "@af/core/testing";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { fetchCommit } from "../src/commit";

const signal = new AbortController().signal;

// Other test files fetch at the same time, so what is left behind here needs a place of its own.
const temporary = await mkdtemp(join(tmpdir(), "af-commit-"));
vi.stubEnv("TMPDIR", temporary);
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(temporary, { recursive: true, force: true });
});
const left = () => readdirSync(temporary).filter((name) => name.startsWith("codebase-index-"));

async function repository(files: Record<string, string>) {
  const fixture = await createGitFixture(files);
  onTestFinished(() => fixture.cleanup());
  execFileSync("git", ["config", "uploadpack.allowFilter", "true"], { cwd: fixture.path });
  return { fixture, remote: { url: "file://" + fixture.path, env: {} } };
}

it("hands out the files of the newest commit, and leaves nothing behind", async () => {
  const { fixture, remote } = await repository({
    "src/Limits.java": "class Limits {}\n",
    "docs/über uns.md": "Größe\n",
    "large.txt": "x".repeat(5000),
    "empty.txt": "",
  });
  await symlink("/etc/passwd", join(fixture.path, "link"));
  const sha = await commitToFixture(fixture, {
    "utf16.txt": Buffer.from("\uFEFFlimits", "utf16le").toString("latin1"),
  });
  const commit = await fetchCommit(remote, { mostBytes: 1000, signal });
  expect(left()).toHaveLength(1);
  expect(commit.sha).toBe(sha);
  // Not the link, which could point anywhere.
  expect([...commit.files.keys()].sort()).toEqual([
    "docs/über uns.md",
    "empty.txt",
    "large.txt",
    "src/Limits.java",
    "utf16.txt",
  ]);
  const wanted = ["docs/über uns.md", "large.txt", "empty.txt", "src/Limits.java"];
  const texts = [];
  for await (const file of commit.texts(wanted)) texts.push(file);
  expect(texts).toEqual([
    { path: "docs/über uns.md", text: "Größe\n" },
    { path: "large.txt" },
    { path: "empty.txt", text: "" },
    { path: "src/Limits.java", text: "class Limits {}\n" },
  ]);
  await commit.remove();
  expect(left()).toEqual([]);
});

it("reads on when a file is larger than what git hands over at once", async () => {
  const text = "0123456789abcdef\n".repeat(20_000);
  const { remote } = await repository({ "a.txt": text, "b.txt": "after" });
  const commit = await fetchCommit(remote, { mostBytes: 1 << 20, signal });
  const texts = [];
  for await (const file of commit.texts(["a.txt", "b.txt"])) texts.push(file.text);
  expect(texts).toEqual([text, "after"]);
  // Whoever stops in the middle can do so.
  for await (const { path } of commit.texts(["a.txt", "b.txt"])) {
    expect(path).toBe("a.txt");
    break;
  }
  await commit.remove();
});

it("says what git says when a repository cannot be fetched, and cleans up", async () => {
  const nowhere = { url: "file:///nowhere/at-all", env: {} };
  await expect(fetchCommit(nowhere, { mostBytes: 1000, signal })).rejects.toThrow(
    /repository|exist/,
  );
  const { remote } = await repository({ "a.txt": "a" });
  const stopped = { mostBytes: 1000, signal: AbortSignal.abort() };
  await expect(fetchCommit(remote, stopped)).rejects.toThrow();
  // Nothing but the protocols that repositories are served with.
  const other = { url: "ext::sh -c touch% /tmp/never", env: {} };
  await expect(fetchCommit(other, { mostBytes: 1000, signal })).rejects.toThrow(/not allowed/);
  expect(left()).toEqual([]);
});
