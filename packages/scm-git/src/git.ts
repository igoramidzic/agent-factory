/**
 * Source control as plain git: no hosting API, no token, no pull requests.
 *
 * Everything goes through the `git` on the machine the worker runs on, with that
 * machine's own credentials (an SSH key, a credential helper), which is the one
 * thing a laptop that can already `git push` is sure to have. Each repository gets
 * a bare mirror in the factory's data directory:
 *
 *  - reading: the mirror fetches the remote's branches; a sandbox clones from a
 *    bundle of the mirror, so it needs neither a route to the remote nor a
 *    credential for it;
 *  - publishing: the change arrives as file contents, becomes a commit in the
 *    mirror (built in a scratch index, never a checkout) and is pushed from there.
 *
 * The task ends with the branch. Opening the merge request is left to a person,
 * or to a hosting adapter added later; if the remote answers the push with a link
 * for opening one (GitLab does), it is passed along.
 */

import { gitPublication } from "./publication";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
  CloneAccess,
  PublishBranchInput,
  PullRequest,
  PullRequestInfo,
  RepoInfo,
  ReviewerRequestResult,
  ScmProvider,
} from "@af/core";

export interface GitIdentity {
  name: string;
  email: string;
}

export interface GitScmOptions {
  /** Where the mirrors live: `<dataDir>/repos`. */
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
  /** A fetch is reused for this long instead of repeated. Default 30 s. */
  fetchTtlMs?: number;
  /**
   * Extra environment for every git command that talks to the remote: how a
   * hosting adapter passes a token (as `GIT_CONFIG_*`), so it is never written to
   * the mirror's configuration or shown in a command line.
   */
  env?: Record<string, string>;
  /**
   * Sent with every push as `--push-option`. GitLab opens a merge request for the
   * pushed branch on `merge_request.create`, with no API and no token.
   */
  pushOptions?: readonly string[];
  /** The adapter's id. Default `git`. */
  id?: string;
}

const NOT_SUPPORTED =
  "The git source-control adapter pushes branches and opens no pull or merge requests.";
const GIT_TIMEOUT_MS = 15 * 60_000;
const FALLBACK_IDENTITY: GitIdentity = { name: "agent-factory", email: "agent-factory@localhost" };

interface GitResult {
  exitCode: number;
  stdout: Buffer;
  stderr: string;
}

export function runGit(
  binary: string,
  args: readonly string[],
  options: {
    cwd?: string;
    signal?: AbortSignal;
    limit?: number;
    env?: Record<string, string>;
    stdin?: string | Uint8Array;
  } = {},
): Promise<GitResult> {
  return new Promise((done, reject) => {
    const child = spawn(binary, [...args], {
      signal: options.signal,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      // Never wait on a prompt nobody can see: a missing credential is an error.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (options.limit && size > options.limit) child.kill("SIGKILL");
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run ${binary}: ${error.message}`, { cause: error }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ exitCode: code ?? 1, stdout: Buffer.concat(out), stderr });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.stdin === undefined ? undefined : Buffer.from(options.stdin));
  });
}

function lastLines(text: string, max = 1200): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `[...] ${trimmed.slice(-max)}`;
}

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

/**
 * The page a remote offers for opening (or viewing) a merge or pull request, from
 * what it printed in answer to a push. GitLab, Bitbucket and Gitea all
 * print one on a `remote:` line.
 */
export function findReviewUrl(pushOutput: string): string | undefined {
  for (const line of pushOutput.split("\n")) {
    const match = /^remote:\s+(https?:\/\/\S+)/.exec(line.trim());
    const url = match?.[1];
    if (url && /merge_requests|\/pull\/|pull-requests|\/compare\//.test(url)) return url;
  }
  return undefined;
}

/**
 * Operations on one mirror run one after another, by directory: every adapter in
 * this process shares them. GitLab sign-in makes one adapter per person, all over
 * the same mirrors, and two git commands at once in one repository fail on its locks.
 */
const mirrorQueues = new Map<string, Promise<unknown>>();

export function createGitScm(options: GitScmOptions): ScmProvider {
  const binary = options.git ?? "git";
  const reposDir = join(options.dataDir, "repos");
  const fetchTtlMs = options.fetchTtlMs ?? 30_000;
  const canWrite = options.mode !== "read-only";

  interface Mirror {
    dir: string;
    url: string;
    ready: boolean;
    fetchedAt: number;
  }
  const mirrors = new Map<string, Mirror>();

  function mirror(slug: string): Mirror {
    let entry = mirrors.get(slug);
    if (!entry) {
      const url = resolveRemoteUrl(slug, options);
      const readable = slug.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
      const hash = createHash("sha256").update(url).digest("hex").slice(0, 10);
      entry = {
        dir: join(reposDir, `${readable.slice(-60) || "repo"}-${hash}.git`),
        url,
        ready: false,
        fetchedAt: 0,
      };
      mirrors.set(slug, entry);
    }
    return entry;
  }

  /** Run `work` once everything queued before it on this mirror is done. */
  function exclusive<T>(entry: Mirror, work: () => Promise<T>): Promise<T> {
    const next = (mirrorQueues.get(entry.dir) ?? Promise.resolve()).then(work, work);
    mirrorQueues.set(
      entry.dir,
      next.catch(() => undefined),
    );
    return next;
  }

  async function git(
    entry: Mirror,
    args: readonly string[],
    extra: { env?: Record<string, string>; stdin?: string | Uint8Array } = {},
  ): Promise<GitResult> {
    return runGit(binary, args, {
      cwd: entry.dir,
      ...extra,
      // Name the mirror rather than let git find it from the working directory:
      // with `safe.bareRepository=explicit` git refuses a bare repository it finds.
      env: { ...options.env, ...extra.env, GIT_DIR: entry.dir },
    });
  }

  /** Like `git`, but a non-zero exit is an error saying what was being done. */
  async function must(
    entry: Mirror,
    what: string,
    args: readonly string[],
    extra: { env?: Record<string, string>; stdin?: string | Uint8Array } = {},
  ): Promise<string> {
    const result = await git(entry, args, extra);
    if (result.exitCode !== 0) {
      throw new Error(
        `${what} failed: ${lastLines(result.stderr) || `git exited ${result.exitCode}`}`,
      );
    }
    return result.stdout.toString().trim();
  }

  async function prepare(entry: Mirror): Promise<void> {
    if (entry.ready) return;
    const exists = await stat(join(entry.dir, "HEAD")).then(
      () => true,
      () => false,
    );
    if (!exists) {
      await mkdir(entry.dir, { recursive: true });
      await must(entry, "Creating the mirror", ["init", "--quiet", "--bare"]);
    }
    // An earlier attempt can stop between creating the mirror and adding its remote.
    const hasOrigin = (await git(entry, ["remote", "get-url", "origin"])).exitCode === 0;
    await must(entry, exists ? "Updating the mirror" : "Creating the mirror", [
      "remote",
      hasOrigin ? "set-url" : "add",
      "origin",
      entry.url,
    ]);
    // Branches only: no tags, and none of the review refs a hosting service adds.
    await must(entry, "Configuring the mirror", [
      "config",
      "remote.origin.fetch",
      "+refs/heads/*:refs/heads/*",
    ]);
    entry.ready = true;
  }

  async function refreshMirror(entry: Mirror, force = false): Promise<void> {
    await prepare(entry);
    if (!force && Date.now() - entry.fetchedAt < fetchTtlMs) return;
    const result = await git(entry, ["fetch", "--quiet", "--prune", "--no-tags", "origin"]);
    if (result.exitCode !== 0) {
      throw new Error(
        `Could not fetch ${entry.url}: ${lastLines(result.stderr)}. The worker uses this machine's git credentials; check that \`git ls-remote ${entry.url}\` works in a terminal.`,
      );
    }
    entry.fetchedAt = Date.now();
  }

  async function revParse(entry: Mirror, rev: string): Promise<string | null> {
    const result = await git(entry, ["rev-parse", "--verify", "--quiet", rev]);
    const sha = result.stdout.toString().trim();
    return result.exitCode === 0 && sha ? sha : null;
  }

  let identity: Promise<GitIdentity> | undefined;
  function author(): Promise<GitIdentity> {
    identity ??= (async () => {
      const host = await readGitIdentity(binary);
      return {
        name: options.author?.name ?? host.name ?? FALLBACK_IDENTITY.name,
        email: options.author?.email ?? host.email ?? FALLBACK_IDENTITY.email,
      };
    })();
    return identity;
  }

  /** The tree of `baseSha` with `changes` applied, built in an index of its own. */
  async function buildTree(entry: Mirror, input: PublishBranchInput): Promise<string> {
    const env = { GIT_INDEX_FILE: join(entry.dir, `agent-factory-index-${randomUUID()}`) };
    try {
      await must(entry, "Reading the base commit", ["read-tree", input.baseSha], { env });
      const lines: Buffer[] = [];
      for (const change of input.changes) {
        if (change.kind === "delete") {
          // Mode 0 removes the path from the index.
          lines.push(Buffer.from(`0 ${"0".repeat(40)}\t${change.path}\0`));
          continue;
        }
        const blob = await must(entry, `Storing ${change.path}`, ["hash-object", "-w", "--stdin"], {
          stdin: change.content,
        });
        lines.push(Buffer.from(`${change.mode} ${blob}\t${change.path}\0`));
      }
      if (lines.length > 0) {
        await must(entry, "Staging the change", ["update-index", "-z", "--index-info"], {
          env,
          stdin: Buffer.concat(lines),
        });
      }
      return await must(entry, "Writing the tree", ["write-tree"], { env });
    } finally {
      await rm(env.GIT_INDEX_FILE, { force: true });
      await rm(`${env.GIT_INDEX_FILE}.lock`, { force: true });
    }
  }

  const unsupported = (): never => {
    throw new Error(NOT_SUPPORTED);
  };

  return {
    id: options.id ?? "git",
    canWrite,
    opensPullRequests: false,
    publication: (slug) => gitPublication(options, mirror(slug).url, author),

    getRepo(slug): Promise<RepoInfo> {
      const entry = mirror(slug);
      return exclusive(entry, async () => {
        await prepare(entry);
        const listed = await git(entry, ["ls-remote", "--symref", "origin", "HEAD"]);
        if (listed.exitCode !== 0) {
          throw new Error(
            `Could not reach ${entry.url}: ${lastLines(listed.stderr)}. The worker uses this machine's git credentials; check that \`git ls-remote ${entry.url}\` works in a terminal.`,
          );
        }
        let defaultBranch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(listed.stdout.toString())?.[1];
        if (!defaultBranch) {
          // A remote that does not say which branch HEAD is: take the usual names.
          await refreshMirror(entry);
          for (const candidate of ["main", "master", "develop"]) {
            if (await revParse(entry, `refs/heads/${candidate}^{commit}`)) {
              defaultBranch = candidate;
              break;
            }
          }
        }
        if (!defaultBranch) {
          throw new Error(
            `${entry.url} does not say what its default branch is. Set defaultBranch for the repository in the catalog.`,
          );
        }
        return { defaultBranch, isPrivate: true, description: "" };
      });
    },

    getBranchHead(slug, branch): Promise<string | null> {
      const entry = mirror(slug);
      return exclusive(entry, async () => {
        await refreshMirror(entry, true);
        return revParse(entry, `refs/heads/${branch}^{commit}`);
      });
    },

    async getCloneAccess(slug): Promise<CloneAccess> {
      const entry = mirror(slug);
      return {
        url: entry.url,
        headers: {},
        // Fresh authenticated fetch. No other branches, history, mirror config
        // or transport credentials enter the offline container.
        snapshot: async (sha, signal) => {
          if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha)) throw new Error("Invalid revision");
          const cwd = join(reposDir, randomUUID());
          await mkdir(cwd, { recursive: true, mode: 0o700 });
          const run = async (args: string[], stdin?: string) => {
            signal.throwIfAborted();
            const result = await runGit(binary, args, {
              cwd,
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
              entry.url,
              sha,
            ]);
            return await run(["pack-objects", "--stdout", "--revs"], sha + "\n");
          } finally {
            await rm(cwd, { recursive: true, force: true });
          }
        },
        bundle: () =>
          exclusive(entry, async () => {
            await refreshMirror(entry);
            const file = join(entry.dir, `agent-factory-${randomUUID()}.bundle`);
            try {
              await must(entry, "Bundling the repository", [
                "bundle",
                "create",
                "--quiet",
                file,
                "--branches",
              ]);
              return new Uint8Array(await readFile(file));
            } finally {
              await rm(file, { force: true });
            }
          }),
      };
    },

    publishBranch(slug, input): Promise<{ commitSha: string; reviewUrl?: string }> {
      const entry = mirror(slug);
      return exclusive(entry, async () => {
        if (!canWrite) throw new Error("The git source-control adapter is in read-only mode.");
        await prepare(entry);
        const parents = input.parents ?? [input.baseSha];
        // The base, and the branch head a follow-up builds on, must be in the mirror.
        for (const sha of new Set([input.baseSha, ...parents])) {
          if (!(await revParse(entry, `${sha}^{commit}`))) await refreshMirror(entry, true);
          if (!(await revParse(entry, `${sha}^{commit}`))) {
            throw new Error(`Commit ${sha.slice(0, 12)} is not on the remote any more.`);
          }
        }

        const tree = await buildTree(entry, input);
        const who = await author();
        const commitSha = await must(
          entry,
          "Creating the commit",
          ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])],
          {
            env: {
              GIT_AUTHOR_NAME: who.name,
              GIT_AUTHOR_EMAIL: who.email,
              GIT_COMMITTER_NAME: who.name,
              GIT_COMMITTER_EMAIL: who.email,
            },
            stdin: input.message.endsWith("\n") ? input.message : `${input.message}\n`,
          },
        );

        const ref = `refs/heads/${input.branch}`;
        // A branch the factory cut is the factory's to move. One it adds to is
        // moved fast-forward only, which is what a plain push already insists on.
        const push = await git(entry, [
          "push",
          ...(input.parents ? [] : ["--force"]),
          ...(options.pushOptions ?? []).flatMap((option) => ["--push-option", option]),
          "origin",
          `${commitSha}:${ref}`,
        ]);
        if (push.exitCode !== 0) {
          if (input.parents) {
            // Rejected: either someone pushed in between, or this very commit's
            // content is already there from an earlier attempt.
            await refreshMirror(entry, true);
            const current = await revParse(entry, `${ref}^{commit}`);
            if (current) {
              const sameTree = (await revParse(entry, `${current}^{tree}`)) === tree;
              const line = await must(entry, "Reading the branch", [
                "rev-list",
                "--parents",
                "-n",
                "1",
                current,
              ]);
              if (sameTree && line === [current, ...parents].join(" ")) {
                return { commitSha: current };
              }
            }
          }
          throw new Error(
            `Pushing ${input.branch} to ${entry.url} was refused: ${lastLines(push.stderr)}`,
          );
        }
        // Keep the mirror in step, so the next clone has the branch without a fetch.
        await git(entry, ["update-ref", ref, commitSha]);
        const reviewUrl = findReviewUrl(push.stderr);
        return reviewUrl ? { commitSha, reviewUrl } : { commitSha };
      });
    },

    async openPullRequest(): Promise<PullRequest> {
      return unsupported();
    },
    async getPullRequest(): Promise<PullRequestInfo | null> {
      return null;
    },
    async listOpenPullRequests(): Promise<PullRequestInfo[]> {
      return [];
    },
    async updatePullRequest(): Promise<void> {
      unsupported();
    },
    async commentOnPullRequest(): Promise<void> {
      unsupported();
    },
    async requestReviewers(_slug, _prNumber, logins): Promise<ReviewerRequestResult> {
      return { requested: [], skipped: logins.map((login) => ({ login, reason: NOT_SUPPORTED })) };
    },
  };
}
