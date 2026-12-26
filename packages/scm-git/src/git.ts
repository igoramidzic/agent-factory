/**
 * Source control as plain git: no hosting API, no token, no pull requests. Everything goes through
 * the `git` on the machine the API runs on, with that machine's own credentials. The GitHub and
 * GitLab adapters build on this one, and add the host's credentials and its requests.
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { commitShaSchema, type ScmProvider } from "@af/core";
import { gitPublication } from "./publication";
import { runGit } from "./run";

export interface GitIdentity {
  name: string;
  email: string;
}

export interface GitScmOptions {
  /** Where commits are fetched and built, each in a folder that is deleted afterwards. */
  dataDir: string;
  /**
   * Turns a catalog slug into a remote URL: `{slug}` is replaced, as in
   * `git@gitlab.example.com:{slug}.git`. A slug that is already a URL or a path
   * is used as it is.
   */
  urlTemplate?: string | undefined;
  mode?: "read-write" | "read-only";
  /** Who the pushed commits are by. Default: this machine's git identity. */
  author?: { name?: string | undefined; email?: string | undefined };
  /** Relative path slugs are resolved against this. Default: the working directory. */
  baseDir?: string;
  /** The git binary. */
  git?: string;
  /**
   * Extra environment for every git command that talks to the remote: how a
   * hosting adapter passes a token (as `GIT_CONFIG_*`), so it is never written to
   * disk or shown in a command line.
   */
  env?: Record<string, string>;
  /** The adapter's id. Default `git`. */
  id?: string;
}

const FALLBACK_IDENTITY: GitIdentity = { name: "agent-factory", email: "agent-factory@localhost" };

/** This machine's git identity (`user.name`, `user.email`), as far as it is configured. */
export async function readGitIdentity(binary = "git"): Promise<Partial<GitIdentity>> {
  const read = async (key: string): Promise<string | undefined> => {
    try {
      const result = await runGit(binary, ["config", "--get", key]);
      const value = result.stdout.toString().trim();
      return result.exitCode === 0 && value ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const [name, email] = await Promise.all([read("user.name"), read("user.email")]);
  return { ...(name ? { name } : {}), ...(email ? { email } : {}) };
}

/** True for a slug that names a remote by itself: a URL, an scp-style address, a path. */
function isLocation(slug: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:\/\//i.test(slug) || // https://, ssh://, file://
    /^[\w.-]+@[\w.-]+:/.test(slug) || // git@host:group/name.git
    /^(?:[/~.]|[A-Za-z]:[\\/])/.test(slug) // /abs, ~/x, ./x, C:\x
  );
}

/** The remote a catalog slug stands for. */
export function resolveRemoteUrl(
  slug: string,
  options: { urlTemplate?: string | undefined; baseDir?: string } = {},
): string {
  if (isLocation(slug)) {
    if (/^~(?=$|[\\/])/.test(slug)) return join(homedir(), slug.slice(1));
    if (slug.startsWith(".")) return resolve(options.baseDir ?? process.cwd(), slug);
    return slug;
  }
  if (!options.urlTemplate) {
    throw new Error(
      `Cannot tell where repository "${slug}" lives. Use a clone URL or a path as its slug in the catalog, or set AF_SCM_GIT_URL_TEMPLATE (for example git@gitlab.example.com:{slug}.git).`,
    );
  }
  if (!options.urlTemplate.includes("{slug}")) {
    throw new Error("AF_SCM_GIT_URL_TEMPLATE must contain {slug}.");
  }
  return options.urlTemplate.replace("{slug}", slug);
}

export function createGitScm(options: GitScmOptions): ScmProvider {
  const location = (slug: string) => resolveRemoteUrl(slug, options);
  let identity: Promise<GitIdentity> | undefined;
  const author = () =>
    (identity ??= readGitIdentity(options.git).then((host) => ({
      name: options.author?.name ?? host.name ?? FALLBACK_IDENTITY.name,
      email: options.author?.email ?? host.email ?? FALLBACK_IDENTITY.email,
    })));

  return {
    id: options.id ?? "git",
    canWrite: options.mode !== "read-only",
    publication: (slug) => gitPublication(options, location(slug), author),
    async snapshot(slug, commit, signal) {
      const url = location(slug);
      const sha = commitShaSchema.parse(commit);
      await mkdir(options.dataDir, { recursive: true });
      const cwd = await mkdtemp(join(options.dataDir, "snapshot-"));
      const run = async (args: string[], stdin?: string) => {
        signal.throwIfAborted();
        const result = await runGit(options.git ?? "git", args, {
          cwd,
          // Named rather than found: with `safe.bareRepository=explicit` git refuses a bare
          // repository that it finds in the working directory.
          env: { ...options.env, GIT_DIR: cwd },
          signal,
          limit: 128 * 1024 * 1024,
          ...(stdin && { stdin }),
        });
        if (result.exitCode !== 0) throw new Error("Snapshot unavailable");
        return result.stdout;
      };
      try {
        await run([
          "init",
          "--bare",
          "--quiet",
          ...(sha.length === 64 ? ["--object-format=sha256"] : []),
        ]);
        await run([
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-recurse-submodules",
          "--depth=1",
          "--",
          url,
          sha,
        ]);
        return await run(["pack-objects", "--stdout", "--revs"], sha + "\n");
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}
