import {
  initialState,
  parseState,
  projectRoot,
  RepositoryError,
  repositoryRevisionSchema,
  readLimits,
  type Env,
  type Repo,
  type WorkspaceRepositories,
  type RepositoryMetrics,
  type ProviderRequest,
  type RepositorySnapshot,
  type RepositoryTree,
} from "@af/core";
import type { RepositoryRevision } from "@af/core/api-contract";
import type { PgStore } from "@af/db";
import { openGitHubRepository, openGitRepository, resolveRemoteUrl } from "@af/scm-git";
import { openGitLabRepository } from "@af/scm-gitlab";

export type ConversationRepositories = WorkspaceRepositories;

/** One bounded cache per service process. No cached credentials, promises,
 * failed reads, branch heads or authorization decisions. */
export function conversationRepositories(
  store: Pick<PgStore, "getAccessibleRepo">,
  env: Env,
  personalToken?: (userId: string) => Promise<string | null>,
): ConversationRepositories {
  const cache = new Map<string, { value: RepositoryTree | Uint8Array; bytes: number }>();
  let bytes = 0;
  async function cached<T extends RepositoryTree | Uint8Array>(
    metrics: RepositoryMetrics,
    key: string,
    load: () => Promise<T>,
  ) {
    const hit = cache.get(key);
    if (hit) {
      metrics.cacheHits++;
      cache.delete(key);
      cache.set(key, hit);
      return hit.value as T;
    }
    metrics.cacheMisses++;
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
    const { metrics, request } = repositoryRequests(signal);
    let selected: Repo | undefined;
    let personal: string | undefined;
    const user = task.requesterId;
    const { baseBranch, baseSha, pinnedSlug, pinnedProvider } = parseState(task.state);
    async function current() {
      signal.throwIfAborted();
      const start = Date.now();
      const repo = task.repoId && (await store.getAccessibleRepo(user, task.repoId));
      metrics.authorizationMs += Math.max(0, Date.now() - start);
      if (
        !repo ||
        repo.tlaId !== task.tlaId ||
        (pinnedSlug && repo.slug !== pinnedSlug) ||
        (pinnedProvider && repo.scmProvider !== pinnedProvider) ||
        (selected && (repo.scmProvider !== selected.scmProvider || repo.slug !== selected.slug))
      ) {
        throw new RepositoryError("unavailable");
      }
      return repo;
    }
    /** Check settings and sign-in now. The returned function contacts the provider. */
    async function connect(
      repo: Repo,
      ref = baseSha ?? task.options.baseBranch ?? repo.defaultBranch,
    ): Promise<() => Promise<RepositorySnapshot>> {
      switch (repo.scmProvider) {
        case "github":
          if (
            env.AF_PROFILE === "local" &&
            env.AF_AUTH_PROVIDER === "local" &&
            env.AF_GITHUB_ENABLED
          )
            return () => openGitHubRepository(repo.slug, ref, signal, request);
          break;
        case "gitlab": {
          if (!env.AF_GITLAB_ENABLED) break;
          // A missing or expired personal token must never fall back to the service account.
          const token = env.AF_GITLAB_SIGNIN ? await personalToken?.(user) : env.GITLAB_TOKEN;
          if (!token) break;
          if (personal && token !== personal) throw new RepositoryError("unavailable");
          if (env.AF_GITLAB_SIGNIN) personal = token;
          return () =>
            openGitLabRepository(
              { url: env.AF_SCM_GITLAB_URL, token },
              repo.slug,
              ref,
              signal,
              request,
            );
        }
        case "git":
          return () =>
            openGitRepository(
              resolveRemoteUrl(repo.slug, {
                baseDir: projectRoot(),
                urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
              }),
              ref,
              signal,
              request,
            );
      }
      throw new RepositoryError("unavailable");
    }
    return {
      metrics,
      async resolve(ref) {
        const load = await connect(await current(), ref);
        return (await load()).revision;
      },
      async authorize() {
        await current();
        if (personal && (await personalToken?.(user)) !== personal)
          throw new RepositoryError("unavailable");
      },
      async open({ deferred = false } = {}) {
        selected = await current();
        const load = await connect(selected);
        let opened: Promise<RepositorySnapshot> | undefined;
        const snapshot = () =>
          (opened ??= load().then(
            (result) => {
              if (baseSha && result.revision.sha !== baseSha)
                throw new RepositoryError("unavailable");
              return result;
            },
            (error: unknown) => {
              // Let a later read try again after a brief outage.
              opened = undefined;
              throw error;
            },
          ));
        // A pinned commit cannot move, so a turn answered from the cache needs no lookup.
        const { provider, sha, ref } =
          deferred && baseSha
            ? repositoryRevisionSchema.parse({
                provider: selected.scmProvider,
                sha: baseSha,
                ref: baseSha,
              })
            : (await snapshot()).revision;
        const revision = { provider, sha, ref: (baseSha && baseBranch) || ref };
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
            cached(metrics, prefix + JSON.stringify([dir, recursive]), async () =>
              (await snapshot()).tree(dir, recursive),
            ),
          blob: (id) => cached(metrics, prefix + id, async () => (await snapshot()).blob(id)),
        };
      },
    };
  };
}

/** Bound provider reads for both saved and on-demand snapshots. */
export function repositoryRequests(signal: AbortSignal) {
  const metrics: RepositoryMetrics = {
    authorizationMs: 0,
    providerMs: [],
    cacheHits: 0,
    cacheMisses: 0,
    files: 0,
    bytes: 0,
    resultBytes: 0,
    toolCalls: 0,
    limited: false,
  };
  let active = 0;
  let reserved = 0;
  const waiting: (() => void)[] = [];
  const request: ProviderRequest = async (read) => {
    signal.throwIfAborted();
    if (++reserved > readLimits.requests) {
      metrics.limited = true;
      throw new RepositoryError("limit");
    }
    if (active >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    const index = signal.aborted ? -1 : metrics.providerMs.push(0) - 1;
    const start = Date.now();
    try {
      signal.throwIfAborted();
      const value = await read();
      signal.throwIfAborted();
      return value;
    } finally {
      if (index >= 0) metrics.providerMs[index] = Math.max(0, Date.now() - start);
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
  return { metrics, request };
}

/** The commit a repository's branch is at now, read with the person's own access. */
export async function currentRevision(
  repositories: ConversationRepositories,
  user: string,
  repo: Repo,
  signal: AbortSignal,
  baseBranch?: string,
): Promise<RepositoryRevision> {
  const access = repositories(
    {
      requesterId: user,
      tlaId: repo.tlaId,
      repoId: repo.id,
      state: initialState(),
      options: { workflow: "conversation", ...(baseBranch && { baseBranch }) },
    },
    signal,
  );
  const revision = repositoryRevisionSchema.parse((await access.open()).revision);
  await access.authorize();
  if (revision.provider !== repo.scmProvider) throw new RepositoryError("unavailable");
  return revision;
}
