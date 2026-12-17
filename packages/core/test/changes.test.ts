import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_FILE_DIFF_CHARS, MAX_TOTAL_DIFF_CHARS, parseChanges } from "../src/changes";

let dir: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
const write = (name: string, content: string | Uint8Array) =>
  writeFileSync(path.join(dir, name), content);
/** The change as the pipeline captures it. */
const capture = () => {
  git("add", "-A", ".");
  return git("diff", "--cached", "--binary", "--full-index", "--no-color", "HEAD");
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "af-changes-"));
  git("init", "--quiet");
  write("edit.ts", "one\ntwo\nthree\n");
  write("gone.ts", "bye\n");
  write("old name.ts", "a\nb\nc\nd\ne\nf\n");
  write("run.sh", "echo\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("reads every kind of change git writes", () => {
  write("edit.ts", "one\n-- 2\n++ 2\nthree\n");
  rmSync(path.join(dir, "gone.ts"));
  git("mv", "old name.ts", "new name.ts");
  write("sp ace.ts", "diff --git a/x b/x\n");
  write('café "q".ts', "x");
  write("empty.ts", "");
  write("logo.bin", new Uint8Array([0, 1, 2, 0, 255]));
  chmodSync(path.join(dir, "run.sh"), 0o755);

  const files = new Map(parseChanges(capture()).map((file) => [file.path, file]));
  expect([...files.keys()].sort()).toEqual(
    [
      'café "q".ts',
      "edit.ts",
      "empty.ts",
      "gone.ts",
      "logo.bin",
      "new name.ts",
      "run.sh",
      "sp ace.ts",
    ].sort(),
  );
  expect(files.get("edit.ts")).toMatchObject({ status: "modified", additions: 2, deletions: 1 });
  expect(files.get("edit.ts")?.diff).toBe("@@ -1,3 +1,4 @@\n one\n-two\n+-- 2\n+++ 2\n three");
  expect(files.get("gone.ts")).toMatchObject({ status: "deleted", additions: 0, deletions: 1 });
  expect(files.get("new name.ts")).toMatchObject({
    status: "renamed",
    oldPath: "old name.ts",
    diff: "",
  });
  expect(files.get("sp ace.ts")).toMatchObject({ status: "added", additions: 1 });
  expect(files.get("empty.ts")).toMatchObject({ status: "added", additions: 0, diff: "" });
  expect(files.get("logo.bin")).toMatchObject({ status: "added", binary: true, diff: "" });
  expect(files.get("run.sh")).toMatchObject({ status: "modified", binary: false, diff: "" });
});

it("has no files when nothing changed", () => {
  expect(parseChanges(capture())).toEqual([]);
});

it("lists a file whose diff is too long, with its counts but without the diff", () => {
  write("big.ts", "x\n".repeat(MAX_FILE_DIFF_CHARS));
  write("small.ts", "x\n");
  const [big, small] = parseChanges(capture());
  expect(big).toMatchObject({ path: "big.ts", additions: MAX_FILE_DIFF_CHARS, diff: null });
  expect(small?.diff).toContain("+x");
});

it("stops sending diffs once the whole change is too long", () => {
  const line = `${"x".repeat(99)}\n`;
  const count = Math.ceil(MAX_TOTAL_DIFF_CHARS / (MAX_FILE_DIFF_CHARS * 0.8)) + 2;
  for (let i = 0; i < count; i++) {
    write(`f${String(i).padStart(2, "0")}.ts`, line.repeat((MAX_FILE_DIFF_CHARS * 0.8) / 100));
  }
  const files = parseChanges(capture());
  expect(files).toHaveLength(count);
  expect(files[0]?.diff).not.toBeNull();
  expect(files.at(-1)?.diff).toBeNull();
});
