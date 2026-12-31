/** Real git repositories for a simulated GitLab, made from the files of the test chats. */

import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { FileChanges, Files } from "@af/chat-cases";

const run = promisify(execFile);

/** Nothing of this machine's own git settings, such as a hook or a signing key. */
const CLEAN = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Maya Chen",
  GIT_AUTHOR_EMAIL: "maya@example.com",
  GIT_COMMITTER_NAME: "Maya Chen",
  GIT_COMMITTER_EMAIL: "maya@example.com",
};

export type Git = (...args: string[]) => Promise<string>;

export const gitIn =
  (cwd: string): Git =>
  async (...args) =>
    (
      await run("git", args, {
        cwd,
        env: { PATH: process.env.PATH, ...CLEAN },
        maxBuffer: 32 * 1024 * 1024,
      })
    ).stdout;

async function write(directory: string, files: FileChanges) {
  for (const [path, text] of Object.entries(files)) {
    const file = join(directory, path);
    if (text === null) await rm(file);
    else {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }
  }
}

/**
 * A bare repository with `main` and a branch for each set of changes. Whoever may read it can fetch
 * any commit of it, as on GitLab.
 */
export async function createRepository(
  { bare, checkout }: { bare: string; checkout: string },
  files: Files,
  branches: { name: string; message: string; changes: FileChanges }[],
): Promise<Git> {
  await mkdir(checkout, { recursive: true });
  const git = gitIn(checkout);
  await git("init", "--quiet", "--initial-branch=main");
  await write(checkout, files);
  await git("add", "--all");
  await git("commit", "--quiet", "--message", "Start the project");
  for (const { name, message, changes } of branches) {
    await git("checkout", "--quiet", "-b", name, "main");
    await write(checkout, changes);
    await git("add", "--all");
    await git("commit", "--quiet", "--message", message);
  }
  await git("checkout", "--quiet", "main");
  await mkdir(dirname(bare), { recursive: true });
  await git("clone", "--quiet", "--bare", ".", bare);
  await rm(checkout, { recursive: true });
  const served = gitIn(bare);
  await served("config", "http.receivepack", "true");
  await served("config", "uploadpack.allowAnySHA1InWant", "true");
  return served;
}
