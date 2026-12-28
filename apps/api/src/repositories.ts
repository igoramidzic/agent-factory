import {
  initialState,
  parseState,
  projectRoot,
  RepositoryError,
  repositoryRequests,
  repositoryRevisionSchema,
  snapshotCache,
  usesPersonalGitLab,
  type Env,
  type Repo,
  type WorkspaceRepositories,
  type RepositorySnapshot,
} from "@af/core";
import type { RepositoryBranches, RepositoryRevision } from "@af/core/api-contract";
import type { PgStore } from "@af/db";
import {
  listGitBranches,
  listGitHubBranches,
  openGitHubRepository,
  openGitRepository,
  resolveRemoteUrl,
} from "@af/scm-git";
import { listGitLabBranches, openGitLabRepository } from "@af/scm-gitlab";

export type ConversationRepositories = WorkspaceRepositories;

/** Without a token that GitLab takes. Only where it is a plugin can the person connect it. */
export const withoutGitLab = (env: Pick<Env, "AF_GITLAB_PLUGIN">) =>
  new RepositoryError(env.AF_GITLAB_PLUGIN ? "disconnected" : "unavailable");

/** Each repository as the person whose chat it is may read it now. One cache serves them all. */
export function conversationRepositories(
  store: Pick<PgStore, "getAccessibleRepo">,
  env: Env,
  personalToken?: (userId: string) => Promise<string | null>,
): ConversationRepositories {
  const cached = snapshotCache();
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
    function refused(error: unknown): never {
      throw error instanceof RepositoryError && error.code === "disconnected"
        ? withoutGitLab(env)
        : error;
    }
    /** Check settings and sign-in now. The returned functions contact the provider. */
    async function connect(repo: Repo): Promise<{
      open(ref: string | undefined): Promise<RepositorySnapshot>;
      branches(search: string): Promise<RepositoryBranches>;
    }> {
      switch (repo.scmProvider) {
        case "github":
          if (
            env.AF_PROFILE === "local" &&
            env.AF_AUTH_PROVIDER === "local" &&
            env.AF_GITHUB_ENABLED
          )
            return {
              open: (ref) => openGitHubRepository(repo.slug, ref, signal, request),
              branches: (search) => listGitHubBranches(repo.slug, search, signal, request),
            };
          break;
        case "gitlab": {
          if (!env.AF_GITLAB_ENABLED) break;
          // A missing or expired personal token must never fall back to the service account.
          const token = usesPersonalGitLab(env) ? await personalToken?.(user) : env.GITLAB_TOKEN;
          if (!token) throw withoutGitLab(env);
          if (personal && token !== personal) throw new RepositoryError("unavailable");
          if (usesPersonalGitLab(env)) personal = token;
          const host = { url: env.AF_SCM_GITLAB_URL, token };
          return {
            open: (ref) =>
              openGitLabRepository(host, repo.slug, ref, signal, request).catch(refused),
            branches: (search) =>
              listGitLabBranches(host, repo.slug, search, signal, request).catch(refused),
          };
        }
        case "git": {
          const location = resolveRemoteUrl(repo.slug, {
            baseDir: projectRoot(),
            urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
          });
          return {
            open: (ref) => openGitRepository(location, ref, signal, request),
            branches: (search) => listGitBranches(location, search, signal, request),
          };
        }
      }
      throw new RepositoryError("unavailable");
    }
    return {
      metrics,
      async resolve(ref) {
        const host = await connect(await current());
        return (await host.open(ref)).revision;
      },
      async branches(search = "") {
        const repo = await current();
        const found = await (await connect(repo)).branches(search);
        return { ...found, default: repo.defaultBranch || found.default };
      },
      async authorize() {
        await current();
        if (!personal) return;
        const token = await personalToken?.(user);
        if (!token) throw withoutGitLab(env);
        if (token !== personal) throw new RepositoryError("unavailable");
      },
      async open({ deferred = false } = {}) {
        selected = await current();
        const host = await connect(selected);
        const ref = baseSha ?? task.options.baseBranch ?? selected.defaultBranch;
        let opened: Promise<RepositorySnapshot> | undefined;
        const snapshot = () =>
          (opened ??= host.open(ref).then(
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
        const { provider, sha, ...at } =
          deferred && baseSha
            ? repositoryRevisionSchema.parse({
                provider: selected.scmProvider,
                sha: baseSha,
                ref: baseSha,
              })
            : (await snapshot()).revision;
        const revision = { provider, sha, ref: (baseSha && baseBranch) || at.ref };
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
