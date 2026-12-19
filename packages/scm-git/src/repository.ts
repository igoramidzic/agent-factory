import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  directRead,
  type ProviderRequest,
  commitShaSchema,
  MAX_FILE_BYTES,
  MAX_TREE_ENTRIES,
  RepositoryError,
  repositoryRefSchema,
  type RepositorySnapshot,
  type RepositoryTree,
} from "@af/core";
import { githubProject, githubRead } from "./github";

const run = promisify(execFile);

/** Read committed objects only. Never discover a parent repo, fetch missing
 * objects, run filters, follow tree links, initialize a mirror or use an index. */
export async function openGitRepository(
  location: string,
  requested: string | undefined,
  signal: AbortSignal,
  request: ProviderRequest = directRead,
): Promise<RepositorySnapshot> {
  const root = location.startsWith("file://") ? fileURLToPath(location) : location;
  if (!isAbsolute(root)) throw new RepositoryError("unsupported");
  const dot = join(root, ".git");
  const dir = await stat(dot).then(
    () => dot,
    () => root,
  );
  const git = async (args: string[], maxBuffer = 4096) => {
    const { stdout } = await request(() =>
      run("git", ["--no-pager", "--no-replace-objects", "--git-dir=" + dir, ...args], {
        signal,
        timeout: 10000,
        maxBuffer,
        encoding: "buffer",
        env: {
          PATH: process.env.PATH,
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_OPTIONAL_LOCKS: "0",
        },
      }),
    );
    return stdout;
  };
  const ref = repositoryRefSchema.parse(
    requested ?? (await git(["symbolic-ref", "--short", "HEAD"])).toString().trim(),
  );
  const target = commitShaSchema.safeParse(ref).success ? ref : "refs/heads/" + ref;
  const sha = commitShaSchema.parse(
    (await git(["rev-parse", "--verify", "--end-of-options", target + "^{commit}"]))
      .toString()
      .trim(),
  );
  if (target === ref && sha !== ref) throw new RepositoryError("unavailable");
  return {
    revision: { provider: "git", ref, sha },
    async tree(directory, recursive) {
      const raw = await git(
        [
          "ls-tree",
          "-z",
          "-l",
          ...(recursive ? ["-r", "-t"] : []),
          directory ? sha + ":" + directory : sha,
        ],
        4 * 1024 * 1024,
      );
      const lines = raw.toString().split("\0");
      lines.pop();
      return {
        truncated: lines.length > MAX_TREE_ENTRIES,
        entries: lines.slice(0, MAX_TREE_ENTRIES).map((line) => {
          const tab = line.indexOf("\t");
          const [mode, , id, size] = line.slice(0, tab).split(/ +/);
          const path = line.slice(tab + 1);
          return {
            path: directory ? directory + "/" + path : path,
            mode: mode!,
            id: id!,
            ...(size !== "-" && { size: Number(size) }),
          };
        }),
      };
    },
    blob: (id) => git(["cat-file", "blob", commitShaSchema.parse(id)], MAX_FILE_BYTES),
  };
}

interface GitHubTree {
  truncated: boolean;
  tree: { path: string; mode: string; sha: string; size?: number }[];
}

/** Use the authenticated CLI for GETs only. The contents API can dereference
 * symlinks, so resolve regular blob IDs from the commit tree instead. */
export async function openGitHubRepository(
  slug: string,
  requested: string | undefined,
  signal: AbortSignal,
  request: ProviderRequest = directRead,
): Promise<RepositorySnapshot> {
  const base = "repos/" + githubProject(slug);
  const read = async <T>(path: string) =>
    (await request(() => githubRead(base + path, signal))) as T;
  const ref = repositoryRefSchema.parse(
    requested ?? (await read<{ default_branch: string }>("")).default_branch,
  );
  const target = commitShaSchema.safeParse(ref).success
    ? ref
    : (
        await read<{ object: { sha: string } }>(
          "/git/ref/heads/" + ref.split("/").map(encodeURIComponent).join("/"),
        )
      ).object.sha;
  const sha = commitShaSchema.parse(target);
  const commit = await read<{ sha: string; tree: { sha: string } }>("/git/commits/" + sha);
  if (commit.sha !== sha) throw new RepositoryError("unavailable");
  const trees = new Map([["", commitShaSchema.parse(commit.tree.sha)]]);
  async function tree(directory: string, recursive: boolean): Promise<RepositoryTree> {
    if (!trees.has(directory)) {
      const parent = directory.split("/").slice(0, -1).join("/");
      await tree(parent, false);
    }
    const id = trees.get(directory);
    if (!id) throw new RepositoryError("missing");
    const result = await read<GitHubTree>("/git/trees/" + id + (recursive ? "?recursive=1" : ""));
    return {
      truncated: result.truncated || result.tree.length > MAX_TREE_ENTRIES,
      entries: result.tree.slice(0, MAX_TREE_ENTRIES).map((entry) => {
        const path = directory ? directory + "/" + entry.path : entry.path;
        const id = commitShaSchema.parse(entry.sha);
        if (entry.mode === "040000") trees.set(path, id);
        return { path, id, mode: entry.mode, size: entry.size };
      }),
    };
  }
  return {
    revision: { provider: "github", ref, sha },
    tree,
    async blob(id) {
      const file = await read<{ sha: string; encoding: string; content: string; size: number }>(
        "/git/blobs/" + commitShaSchema.parse(id),
      );
      if (file.sha !== id || file.encoding !== "base64" || file.size > MAX_FILE_BYTES)
        throw new RepositoryError("size");
      return Buffer.from(file.content, "base64");
    },
  };
}
