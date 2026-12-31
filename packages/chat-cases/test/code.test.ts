import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { ChatCode } from "../src/code";

const manifest = (name: string, ...needs: string[]) =>
  JSON.stringify({
    name,
    dependencies: Object.fromEntries(needs.map((need) => [need, "workspace:*"])),
  });

function repository() {
  const root = mkdtempSync(join(tmpdir(), "chat-code-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  const write = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  };
  const commit = (subject: string, files: Record<string, string>) => {
    write(files);
    git("add", "-A");
    git("commit", "-qm", subject);
    return git("rev-parse", "--short", "HEAD");
  };
  git("init", "-q");
  const first = commit("first", {
    "apps/api/package.json": manifest("@af/api", "@af/core", "@af/admin-api", "zod"),
    "apps/api/src/main.ts": "1",
    "apps/web/package.json": manifest("@af/web", "@af/core"),
    "packages/core/package.json": manifest("@af/core", "@af/db"),
    "packages/core/src/a.ts": "1",
    "packages/db/package.json": manifest("@af/db"),
    "packages/db/src/b.ts": "1",
    "packages/admin-api/package.json": manifest("@af/admin-api"),
  });
  return { root, git, write, commit, first, code: new ChatCode(root) };
}

it("tells one state of the chats from another, committed or not", async () => {
  const { write, commit, git, first, code } = repository();
  const before = (await code.now())!;
  expect(before).toMatchObject({ revision: first, changed: [] });
  expect(await code.in(first)).toBe(before.code);

  // What a chat never comes across changes nothing.
  const second = commit("others", {
    "apps/web/src/a.ts": "2",
    "packages/admin-api/src/a.ts": "2",
    "packages/core/test/a.test.ts": "2",
    "packages/core/README.md": "2",
  });
  expect(await code.now()).toMatchObject({ code: before.code, revision: second });
  expect(await code.since(first)).toEqual([]);

  // A package that is only needed by another package counts as well, before it is committed too.
  write({ "packages/db/src/b.ts": "2", "packages/core/src/new.ts": "1", "apps/web/b.ts": "1" });
  const changed = (await code.now())!;
  expect(changed.code).not.toBe(before.code);
  expect(changed.changed.sort()).toEqual(["packages/core/src/new.ts", "packages/db/src/b.ts"]);
  const third = commit("feat: tabs\tin it", {});
  expect(await code.now()).toEqual({ code: changed.code, revision: third, changed: [] });
  expect(await code.since(first)).toEqual([
    { id: third, subject: "feat: tabs\tin it", at: expect.any(Date) as Date },
  ]);

  git("rm", "-q", "--cached", "packages/core/src/new.ts");
  rmSync(join(code["root"], "packages/core/src/new.ts"));
  expect((await code.now())!.changed).toEqual(["packages/core/src/new.ts"]);
});

it("knows nothing without git, or of a commit that is gone", async () => {
  const { code } = repository();
  expect(await code.in("abc1234")).toBeNull();
  expect(await code.since("abc1234")).toBeNull();
  const folder = mkdtempSync(join(tmpdir(), "no-git-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  expect(await new ChatCode(folder).now()).toBeNull();
});

it("tells the same without git, as in the image of a deployment", async () => {
  const { root, write, code } = repository();
  const known = (await code.now())!;
  rmSync(join(root, ".git"), { recursive: true });
  // What an install and a build leave there says nothing about the chats.
  write({
    "packages/core/node_modules/zod/index.js": "1",
    "packages/db/dist/b.js": "1",
    "apps/web/src/a.ts": "2",
  });
  expect(await code.now()).toEqual({ code: known.code, revision: null, changed: [] });
  write({ "packages/db/src/b.ts": "2" });
  expect((await code.now())!.code).not.toBe(known.code);
});
