import {
  commitShaSchema,
  githubRepoRequestSchema,
  gitlabProjectPathSchema,
  initialState,
  RepositoryError,
  sensitive,
  type DiscoveryRepository,
  type Env,
  type Repo,
  type RepositoryAccess,
  type RepositoryDiscovery,
} from "@af/core";
import type { PgStore } from "@af/db";
import { githubDirectory, githubProject, openGitHubRepository } from "@af/scm-git";
import { createGitLabDirectory, openGitLabRepository, projectPath } from "@af/scm-gitlab";
import { repositoryRequests, type ConversationRepositories } from "./repositories";

const PAGE_SIZE = 20;
const unavailable = () => new RepositoryError("unavailable");
const key = (provider: string, slug: string) => provider + ":" + slug.toLowerCase();

// A configured clone URL wins over a provider result, including read-only policies.
function remoteKey(repo: Repo, instance: string) {
  const { scmProvider, slug } = repo;
  try {
    if (
      scmProvider === "github" ||
      (scmProvider === "git" && /^(https:\/\/github\.com\/|git@github\.com:)/i.test(slug))
    )
      return key("github", githubProject(slug.replace(/^git@github\.com:/i, "")));
    if (scmProvider === "git") {
      const host = /^git@([^:]+):/.exec(slug)?.[1] ?? new URL(slug).hostname;
      if (host.toLowerCase() !== new URL(instance).hostname) return;
    }
    if (scmProvider === "gitlab" || scmProvider === "git")
      return key("gitlab", projectPath(slug, instance));
  } catch {
    // Local paths and unrelated remotes have no provider identity.
  }
  return undefined;
}

function description(text: string) {
  return text && !sensitive.test(text)
    ? { description: text.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 160) }
    : {};
}

function safeIdentity(value: string) {
  return !!value && !sensitive.test(value) && !/[\p{Cc}\p{Cf}]|:\/\/[^/]*@|[?#]/u.test(value);
}

/** Per-turn, read-only exploration. Only the eventual user selection can register a project. */
export function conversationDiscovery(
  store: Pick<PgStore, "listReposForUser">,
  env: Env,
  repositories: ConversationRepositories,
  personalToken?: (userId: string) => Promise<string | null>,
) {
  const github =
    env.AF_PROFILE === "local" && env.AF_AUTH_PROVIDER === "local" && env.AF_GITHUB_ENABLED;
  const gitlab = env.AF_GITLAB_ENABLED && env.AF_GITLAB_SIGNIN;
  const url = env.AF_SCM_GITLAB_URL;
  return (user: string, signal: AbortSignal): RepositoryDiscovery => {
    const offered = new Set<string>();
    let searches = 0;
    async function catalog() {
      signal.throwIfAborted();
      const all = await store.listReposForUser(user);
      return all.filter(
        ({ scmProvider }) =>
          scmProvider === "git" ||
          (scmProvider === "github" && github) ||
          (scmProvider === "gitlab" && env.AF_GITLAB_ENABLED),
      );
    }
    async function credential() {
      const token = gitlab && (await personalToken?.(user));
      if (!token) throw unavailable();
      return token;
    }
    async function search(query: string, offset: number) {
      signal.throwIfAborted();
      if (
        ++searches > 6 ||
        query.length > 128 ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 200
      )
        throw new RepositoryError("limit");
      if (sensitive.test(query)) throw new RepositoryError("blocked");
      const needle = query.trim().toLowerCase();
      const matches = (...fields: string[]) => fields.some((s) => s.toLowerCase().includes(needle));
      const found: DiscoveryRepository[] = [];
      const saved = await catalog();
      const seen = new Set(saved.map((repo) => remoteKey(repo, url)));
      for (const repo of saved) {
        const { tlaKey: tla, name, slug, scmProvider, aliases } = repo;
        if (
          ![tla, name, slug].every(safeIdentity) ||
          !matches(tla + "/" + name, slug, repo.description, ...aliases)
        )
          continue;
        found.push({
          provider: scmProvider as DiscoveryRepository["provider"],
          slug,
          ref: { tla, repo: name },
          readOnly: repo.readOnly,
          ...description(repo.description),
        });
      }
      const warnings: string[] = [];
      function add(provider: "github" | "gitlab", slug: string, text: string, readOnly: boolean) {
        const id = key(provider, slug);
        if (seen.has(id) || !safeIdentity(slug)) return;
        seen.add(id);
        found.push({ provider, slug, readOnly, ...description(text) });
      }
      const end = offset + PAGE_SIZE;
      if (github && found.length <= end) {
        try {
          const { projects } = await githubDirectory.status();
          for (const p of projects) {
            if (
              p.defaultBranch &&
              matches(p.slug, p.description) &&
              githubRepoRequestSchema.shape.slug.safeParse(p.slug).success
            )
              add("github", p.slug, p.description, p.archived || !p.canPush);
          }
        } catch {
          warnings.push("GitHub discovery is unavailable.");
        }
      }
      if (gitlab && found.length <= end) {
        const start = found.length;
        try {
          const token = await credential();
          const directory = createGitLabDirectory({
            url,
            token,
            fetch: (target, init) =>
              fetch(target, {
                ...init,
                redirect: "error",
                signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
              }),
          });
          let afterId = 0;
          for (let page = 1; page <= 3; page++) {
            const batch = await directory.listProjects({
              search: query,
              scope: "member",
              limit: 100,
              afterId,
            });
            if (token !== (await credential())) throw unavailable();
            for (const p of batch) {
              if (
                p.defaultBranch &&
                gitlabProjectPathSchema.safeParse(p.path).success &&
                !p.path.includes(token)
              )
                add(
                  "gitlab",
                  p.path,
                  p.description.includes(token) ? "" : p.description,
                  p.archived || !p.canPush,
                );
            }
            if (batch.length < 100 || found.length > end) break;
            const last = batch.at(-1)?.id;
            if (!last || !Number.isSafeInteger(last) || last <= afterId || page === 3) {
              warnings.push("GitLab results are partial. Narrow the search.");
              break;
            }
            afterId = last;
          }
        } catch {
          found.length = start;
          warnings.push("GitLab discovery is unavailable.");
        }
      }
      signal.throwIfAborted();
      const repositories = found.slice(offset, end);
      for (const repo of repositories) if (!repo.ref) offered.add(key(repo.provider, repo.slug));
      if (found.length > end && offset >= 200)
        warnings.push("More matches exist. Narrow the search.");
      return {
        repositories,
        more: found.length > end && offset < 200,
        warning: warnings.join(" ") || undefined,
      };
    }

    function access({ provider, slug, ref }: DiscoveryRepository, sha?: string): RepositoryAccess {
      const { request, metrics } = repositoryRequests(signal);
      let saved: RepositoryAccess | undefined;
      let token: string | undefined;
      let pinned = sha;
      let verifiedGitHubPath = false;
      async function open() {
        signal.throwIfAborted();
        if (sha !== undefined && !commitShaSchema.safeParse(sha).success) throw unavailable();
        const current = await catalog();
        if (ref) {
          const repo = current.find(
            (r) =>
              r.tlaKey === ref.tla &&
              r.name === ref.repo &&
              r.scmProvider === provider &&
              r.slug === slug,
          );
          if (!repo) throw unavailable();
          saved ??= repositories(
            {
              requesterId: user,
              repoId: repo.id,
              tlaId: repo.tlaId,
              options: { workflow: "conversation" },
              state: {
                ...initialState(),
                baseSha: sha ?? null,
                pinnedSlug: slug,
                pinnedProvider: provider,
              },
            },
            signal,
          );
          return saved.open();
        }
        // Only a saved citation can be reopened without this turn's search results.
        const id = key(provider, slug);
        if (!sha && (!offered.has(id) || current.some((r) => remoteKey(r, url) === id)))
          throw unavailable();
        if (
          provider === "github" &&
          github &&
          githubRepoRequestSchema.shape.slug.safeParse(slug).success &&
          githubProject(slug) === slug
        ) {
          if (verifiedGitHubPath && pinned)
            return openGitHubRepository(slug, pinned, signal, request);
          const project = await request(() => githubDirectory.get(slug));
          if (project.slug !== slug) throw unavailable();
          verifiedGitHubPath = true;
          return openGitHubRepository(slug, pinned ?? project.defaultBranch, signal, request);
        }
        if (
          provider === "gitlab" &&
          gitlab &&
          gitlabProjectPathSchema.safeParse(slug).success &&
          projectPath(slug, url) === slug
        ) {
          const fresh = await credential();
          if (token && fresh !== token) throw unavailable();
          token = fresh;
          return openGitLabRepository({ url, token }, slug, pinned, signal, request);
        }
        throw unavailable();
      }
      async function checkedOpen() {
        try {
          const snapshot = await open();
          if (token && (await credential()) !== token) throw unavailable();
          if (
            snapshot.revision.provider !== provider ||
            (pinned && snapshot.revision.sha !== pinned)
          )
            throw unavailable();
          pinned = snapshot.revision.sha;
          return snapshot;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof RepositoryError) throw error;
          throw unavailable();
        }
      }
      return {
        get metrics() {
          return saved?.metrics ?? metrics;
        },
        open: checkedOpen,
        async authorize() {
          if (saved) return saved.authorize();
          // Validate access to the actual commit even if all file reads hit the turn cache.
          await checkedOpen();
        },
        async resolve() {
          throw unavailable();
        },
      };
    }
    return { search, access };
  };
}
