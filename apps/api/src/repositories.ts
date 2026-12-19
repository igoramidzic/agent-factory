import {
  parseState,
  projectRoot,
  RepositoryError,
  type Env,
  type Repo,
  type RepositoryAccess,
  type RepositorySnapshot,
  type RepositoryTree,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import { openGitHubRepository, openGitRepository, resolveRemoteUrl } from "@af/scm-git";
import { openGitLabRepository } from "@af/scm-gitlab";

export type ConversationRepositories = (
  task: Pick<Task, "requesterId" | "tlaId" | "repoId" | "state" | "options">,
  signal: AbortSignal,
) => RepositoryAccess;

/** One bounded cache per service worker. No cached credentials, promises,
 * failed reads, branch heads or authorization decisions. */
export function conversationRepositories(
  store: Pick<PgStore, "getAccessibleRepo">,
  env: Env,
  personalToken?: (userId: string) => Promise<string | null>,
): ConversationRepositories {
  const cache = new Map<string, { value: RepositoryTree | Uint8Array; bytes: number }>();
  let bytes = 0;
  async function cached<T extends RepositoryTree | Uint8Array>(
    key: string,
    load: () => Promise<T>,
  ) {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.value as T;
    }
    const value = await load();
    const size = value instanceof Uint8Array ? value.byteLength : JSON.stringify(value).length * 2;
    if (!cache.has(key)) {
      cache.set(key, { value, bytes: size });
      bytes += size;
      while (cache.size > 128 || bytes > 16 * 1024 * 1024) {
        const first = cache.keys().next().value!;
        bytes -= cache.get(first)!.bytes;
        cache.delete(first);
      }
    }
    return value;
  }

  return (task, signal) => {
    let selected: Repo | undefined;
    let personal: string | undefined;
    const user = task.requesterId;
    const { baseBranch, baseSha } = parseState(task.state);
    async function current() {
      signal.throwIfAborted();
      const repo = task.repoId && (await store.getAccessibleRepo(user, task.repoId));
      if (
        !repo ||
        repo.tlaId !== task.tlaId ||
        (selected && (repo.scmProvider !== selected.scmProvider || repo.slug !== selected.slug))
      ) {
        throw new RepositoryError("unavailable");
      }
      return repo;
    }
    async function open(
      repo: Repo,
      ref = baseSha ?? task.options.baseBranch ?? repo.defaultBranch,
    ): Promise<RepositorySnapshot> {
      switch (repo.scmProvider) {
        case "github":
          if (
            env.AF_PROFILE === "local" &&
            env.AF_AUTH_PROVIDER === "local" &&
            env.AF_GITHUB_ENABLED
          )
            return openGitHubRepository(repo.slug, ref, signal);
          break;
        case "gitlab": {
          if (!env.AF_GITLAB_ENABLED) break;
          // A missing or expired personal token must never fall back to the service account.
          const token = env.AF_GITLAB_SIGNIN ? await personalToken?.(user) : env.GITLAB_TOKEN;
          if (!token) break;
          if (env.AF_GITLAB_SIGNIN) personal = token;
          return openGitLabRepository(
            { url: env.AF_SCM_GITLAB_URL, token },
            repo.slug,
            ref,
            signal,
          );
        }
        case "git":
          return openGitRepository(
            resolveRemoteUrl(repo.slug, {
              baseDir: projectRoot(),
              urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
            }),
            ref,
            signal,
          );
      }
      throw new RepositoryError("unavailable");
    }
    return {
      async resolve(ref) {
        return (await open(await current(), ref)).revision;
      },
      async authorize() {
        await current();
        if (personal && (await personalToken?.(user)) !== personal)
          throw new RepositoryError("unavailable");
      },
      async open() {
        selected = await current();
        const snapshot = await open(selected);
        const revision =
          baseSha && baseBranch ? { ...snapshot.revision, ref: baseBranch } : snapshot.revision;
        const prefix = JSON.stringify([
          user,
          selected.tlaId,
          selected.id,
          selected.slug,
          revision.provider,
          revision.sha,
        ]);
        return {
          revision,
          tree: (dir, recursive) =>
            cached(prefix + JSON.stringify([dir, recursive]), () => snapshot.tree(dir, recursive)),
          blob: (id) => cached(prefix + id, () => snapshot.blob(id)),
        };
      },
    };
  };
}
