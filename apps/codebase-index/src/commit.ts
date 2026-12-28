/**
 * The files of a repository's newest commit, taken out of git one at a time. Nothing is checked
 * out and nothing of it runs. On Cloud Run the disk is memory, so little is fetched and it is
 * thrown away at once.
 */

import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Remote } from "./hosts";

const FETCH_MS = 10 * 60_000;

export interface Commit {
  sha: string;
  /** Its files by path, with their object IDs. Links and submodules are left out. */
  files: Map<string, string>;
  /** The texts of these files, in this order. Without one: it is larger than was asked for. */
  texts(paths: string[]): AsyncIterable<{ path: string; text?: string }>;
  remove(): Promise<void>;
}

function git(cwd: string, args: string[], env: Record<string, string>, signal: AbortSignal) {
  const child = spawn("git", args, {
    cwd,
    signal,
    env: {
      ...process.env,
      // Never wait on a prompt nobody can see, and never use a protocol nobody chose.
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: "https:http:file",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let problem = "";
  child.stderr.on("data", (chunk: Buffer) => (problem = (problem + chunk.toString()).slice(-2000)));
  child.stdin.on("error", () => undefined);
  const ended = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(problem.trim().split("\n").at(-1) || `git ${args[0]} failed.`));
    });
  });
  // Whoever reads the output hears of it from there first.
  ended.catch(() => undefined);
  return { child, ended };
}

async function output(...of: Parameters<typeof git>): Promise<string> {
  const { child, ended } = git(...of);
  child.stdin.end();
  const chunks: Buffer[] = [];
  for await (const chunk of child.stdout) chunks.push(chunk as Buffer);
  await ended;
  return Buffer.concat(chunks).toString();
}

/** Windows tools write UTF-16, and say so in the first two bytes. */
const textOf = (bytes: Buffer) =>
  (bytes[0] === 0xff && bytes[1] === 0xfe
    ? bytes.toString("utf16le")
    : bytes.toString("utf8")
  ).replace(/^\uFEFF/, "");

export async function fetchCommit(
  { url, env }: Remote,
  { mostBytes, signal }: { mostBytes: number; signal: AbortSignal },
): Promise<Commit> {
  const folder = await mkdtemp(join(tmpdir(), "codebase-index-"));
  const remove = () => rm(folder, { recursive: true, force: true });
  try {
    await output(folder, ["init", "--quiet", "--bare", "."], {}, signal);
    await output(
      folder,
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--depth=1",
        `--filter=blob:limit=${mostBytes}`,
        "--",
        url,
        "HEAD",
      ],
      env,
      AbortSignal.any([signal, AbortSignal.timeout(FETCH_MS)]),
    );
    const sha = (await output(folder, ["rev-parse", "FETCH_HEAD"], {}, signal)).trim();
    // Git would now fetch each file that was too large when it is asked for. This forgets where.
    await writeFile(
      join(folder, "config"),
      "[core]\n\trepositoryformatversion = 0\n\tbare = true\n",
    );
    const files = new Map<string, string>();
    const tree = await output(folder, ["ls-tree", "-r", "-z", "--full-tree", sha], {}, signal);
    for (const entry of tree.split("\0")) {
      // "100644 blob <object>\t<path>". A symbolic link is 120000 and a submodule a commit.
      const [, object, path] = /^100\d{3} blob (\w+)\t([^]+)$/.exec(entry) ?? [];
      if (object && path) files.set(path, object);
    }
    return {
      sha,
      files,
      remove,
      async *texts(paths) {
        const { child, ended } = git(folder, ["cat-file", "--batch"], {}, signal);
        child.stdin.end(paths.map((path) => files.get(path) + "\n").join(""));
        const chunks = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
        let bytes = Buffer.alloc(0);
        const more = async () => {
          const next = await chunks.next();
          if (next.done) {
            await ended;
            throw new Error("git ended before all files were read.");
          }
          bytes = Buffer.concat([bytes, next.value]);
        };
        try {
          for (const path of paths) {
            while (!bytes.includes(10)) await more();
            const end = bytes.indexOf(10);
            const [, , size] = bytes.subarray(0, end).toString().split(" ");
            bytes = bytes.subarray(end + 1);
            // "<object> missing"
            if (size === undefined) {
              yield { path };
              continue;
            }
            const length = Number(size);
            while (bytes.length <= length) await more();
            yield { path, text: textOf(bytes.subarray(0, length)) };
            bytes = bytes.subarray(length + 1);
          }
        } finally {
          child.kill();
        }
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}
