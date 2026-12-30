/**
 * GitLab project discovery for the picker and for callers starting tasks directly.
 *
 * Picked projects live in the person's own workspace (a TLA only they use), next
 * to whatever the catalog file lists. A personal account resolves credentials per user.
 */

import {
  errorMessage,
  type AccountStore,
  type CatalogQuery,
  type CatalogResponse,
  type CatalogTla,
  type DirectoryStore,
  type GitLabStatusResponse,
  type Repo,
  type WorkspaceRepo,
} from "@af/core";
import { projectPath, ScmError, type GitLabDirectory, type GitLabProject } from "@af/scm-gitlab";
import { HttpError } from "./errors";

export interface GitLabConnectOptions {
  /** The instance, for saying where the factory looks even when it has no token. */
  url: string;
  /**
   * GitLab as the factory's one token sees it (null: GITLAB_TOKEN is not set), or,
   * where each person has an account of their own here, as that person's does.
   */
  directory: GitLabDirectory | null | ((userId: string) => Promise<GitLabDirectory | null>);
  /** What to tell someone for whom there is no token. Default: how to set GITLAB_TOKEN. */
  missingToken?: string;
  /** People connect their account in the settings, so having none is no problem to report. */
  plugin?: boolean;
  store: Pick<DirectoryStore, "listCatalogForUser"> &
    Pick<AccountStore, "syncWorkspace" | "readOnlyInWorkspace" | "allowEditsInWorkspace">;
  /** The catalog file in use, if any. */
  catalogPath: string | null;
}

export interface GitLabConnect {
  /** Shared server credentials cannot establish a particular user's project access. */
  readonly perUser: boolean;
  discover(
    userId: string,
    catalog: CatalogTla[],
    query: CatalogQuery,
  ): Promise<Omit<CatalogResponse, "tlas">>;
  select(userId: string, slug: string, purpose?: "chat"): Promise<Repo>;
  status(userId: string, search?: string): Promise<GitLabStatusResponse>;
  setRepo(userId: string, slug: string, added: boolean): Promise<void>;
  /**
   * A project is saved with the push access that the person had then. This asks GitLab again
   * about the read-only ones among `repoIds`, and returns those that can be changed by now.
   */
  recheck(userId: string, repoIds: string[]): Promise<string[]>;
}

const PROVIDER = "gitlab";
/** The workspace's key. Catalog file keys are three upper-case letters, so it cannot clash. */
const WORKSPACE_KEY = "gitlab";
const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60_000;

const isWorkspace = (tla: CatalogTla): boolean =>
  tla.settings.scmProvider === PROVIDER &&
  (tla.key === WORKSPACE_KEY || tla.key.startsWith(`${WORKSPACE_KEY}-`));

/** What the example catalog ships with: not anyone's repositories. */
const isPlaceholder = (slug: string): boolean =>
  /(?:^|[@/.])example\.com[:/]/.test(slug) || /^my-group\//.test(slug) || slug === "acme/app";

/** Short names for the task list; the whole path where two projects share a name. */
export function nameProjects(repos: Omit<WorkspaceRepo, "name">[]): WorkspaceRepo[] {
  const shortName = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1);
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const name = shortName(repo.slug).toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const named = repos.map((repo) => ({
    ...repo,
    name:
      (counts.get(shortName(repo.slug).toLowerCase()) ?? 0) > 1
        ? repo.slug.replaceAll("/", "-")
        : shortName(repo.slug),
  }));
  // a/b/api and a-b/api both flatten to a-b-api. Full paths remain unambiguous.
  counts.clear();
  for (const { name } of named) {
    const key = name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return named.map((repo) =>
    counts.get(repo.name.toLowerCase()) === 1 ? repo : { ...repo, name: repo.slug },
  );
}

function explain(error: unknown): string {
  const message = errorMessage(error);
  if (/CERT|certificate|self.signed/i.test(message)) {
    return `${message} The API does not trust the certificate GitLab presented. Behind a TLS-inspecting proxy, set NODE_EXTRA_CA_CERTS in .env to a file with your organisation's root certificates and restart \`pnpm dev\`.`;
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ECONNRESET|UND_ERR/i.test(message)) {
    return `${message} Check AF_SCM_GITLAB_URL in .env. If GitLab is only reachable through a proxy, set HTTPS_PROXY there as well and restart \`pnpm dev\`.`;
  }
  return message;
}

function blockedReason(project: GitLabProject) {
  if (project.archived) return "Archived";
  if (!project.defaultBranch) return "No default branch";
  if (!project.canPush) return "No push access";
  return null;
}

export function createGitLabConnect(options: GitLabConnectOptions): GitLabConnect {
  const { store } = options;
  // With their own token, a person can chat about every project they can read.
  // One they cannot push to stays read-only.
  const readable = typeof options.directory === "function";
  const directoryFor = async (userId: string): Promise<GitLabDirectory | null> =>
    typeof options.directory === "function" ? options.directory(userId) : options.directory;

  function pathFor(repo: Repo) {
    try {
      // A plain git clone URL for this instance also takes precedence over discovery.
      if (repo.scmProvider !== PROVIDER) {
        if (repo.scmProvider !== "git") return;
        const host = new URL(options.url).hostname;
        const remote = /^git@([^:]+):/.exec(repo.slug)?.[1] ?? new URL(repo.slug).hostname;
        if (remote.toLowerCase() !== host) return;
      }
      return projectPath(repo.slug, options.url).toLowerCase();
    } catch {
      return undefined;
    }
  }

  async function lookup(userId: string, slug: string, purpose: "save" | "chat" | "task") {
    const selecting = purpose !== "save";
    let project: GitLabProject | null;
    try {
      const directory = await directoryFor(userId);
      if (!directory) {
        throw new HttpError(
          409,
          "gitlab_not_connected",
          selecting
            ? "Connect your GitLab account in Agent Factory."
            : (options.missingToken ?? "GITLAB_TOKEN is not set."),
        );
      }
      project = await directory.getProject(slug, { verifyDeveloper: selecting || !!readable });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        502,
        "gitlab_unavailable",
        selecting
          ? "GitLab project lookup failed. Check your connection and retry."
          : explain(error),
      );
    }
    if (!project) {
      throw new HttpError(
        404,
        "not_found",
        `GitLab has no project ${slug} that the token can see.`,
      );
    }
    if (project.path.toLowerCase() !== slug.toLowerCase()) {
      throw new HttpError(
        409,
        "gitlab_renamed",
        "The GitLab path changed. Refresh and select the project again.",
      );
    }
    if (!project.defaultBranch) {
      throw new HttpError(
        422,
        "empty_project",
        `${project.path} has no branch yet: push a first commit to it, then add it.`,
      );
    }
    const reason = blockedReason(project);
    if (selecting && reason && !(readable && purpose === "chat"))
      throw new HttpError(403, "gitlab_unwritable", reason);
    return {
      slug: project.path,
      ...(readable && { readOnly: !!reason }),
      description: project.description,
      defaultBranch: project.defaultBranch,
    };
  }

  function saveSelection(
    userId: string,
    slug: string,
    project: Omit<WorkspaceRepo, "name"> | null,
  ) {
    return store.syncWorkspace({
      userId,
      provider: PROVIDER,
      key: WORKSPACE_KEY,
      name: "GitLab",
      repos: (current) => {
        const others = current.filter((repo) => repo.slug.toLowerCase() !== slug.toLowerCase());
        return nameProjects(project ? [...others, project] : others);
      },
    });
  }

  async function recheck(userId: string, repoIds: string[]) {
    // Shared credentials do not show what this person may push to.
    if (!readable || !repoIds.length) return [];
    const held = await store.readOnlyInWorkspace(userId, PROVIDER, repoIds);
    const directory = held.length ? await directoryFor(userId) : null;
    if (!directory) return [];
    const granted = await Promise.all(
      held.map(async ({ id, slug }) => {
        // Without an answer it stays as it is.
        const project = await directory
          .getProject(slug, { verifyDeveloper: true })
          .catch(() => null);
        const same = project?.path.toLowerCase() === slug.toLowerCase();
        return project && same && !blockedReason(project) ? [id] : [];
      }),
    );
    const ids = granted.flat();
    if (ids.length) await store.allowEditsInWorkspace(userId, PROVIDER, ids);
    return ids;
  }

  return {
    recheck,

    async status(userId, search) {
      const directory = await directoryFor(userId);
      const catalog = await store.listCatalogForUser(userId);
      const repos = catalog.flatMap((tla) =>
        tla.repos.map((repo) => ({
          ref: `${tla.key}/${repo.name}`,
          slug: repo.slug,
          provider: repo.scmProvider,
          source: isWorkspace(tla) ? ("added" as const) : ("file" as const),
        })),
      );
      const result: GitLabStatusResponse = {
        url: options.url.replace(/\/+$/, ""),
        hasToken: directory !== null,
        account: null,
        token: null,
        problem: null,
        warnings: [],
        projects: [],
        repos,
        catalogPath: options.catalogPath,
      };

      const placeholders = repos.filter(
        (repo) => repo.source === "file" && isPlaceholder(repo.slug),
      );
      if (placeholders.length > 0) {
        result.warnings.push(
          `${placeholders.map((repo) => repo.ref).join(", ")} ${placeholders.length === 1 ? "is a placeholder" : "are placeholders"} from the example catalog, not real repositories. Delete ${placeholders.length === 1 ? "it" : "them"} from ${options.catalogPath ?? "the catalog file"}.`,
        );
      }

      if (!directory && options.plugin) return { ...result, connectable: true };
      if (!directory) {
        result.problem =
          options.missingToken ??
          "GITLAB_TOKEN is not set. Put an access token with the api scope in .env as GITLAB_TOKEN, then restart `pnpm dev`.";
        return result;
      }

      try {
        const { login, name } = await directory.whoami();
        result.account = { login, name };
      } catch (error) {
        // A fine-grained token is given permissions one by one, and reading its own
        // user is one of them. Nothing the factory does needs it: carry on.
        if (!(error instanceof ScmError) || error.status !== 403) {
          result.problem = explain(error);
          return result;
        }
        result.warnings.push(
          `GitLab accepted the token but would not say whose it is (${error.message}) Tasks do not need this; add User: Read to the token to see the name here.`,
        );
      }
      try {
        result.token = await directory.tokenInfo();
      } catch (error) {
        // GitLab describes access tokens only. One it just accepted for the user
        // is from its OAuth sign-in, which asked for the api scope.
        if (!result.account) {
          result.problem = explain(error);
          return result;
        }
        result.token = null;
      }

      if (result.token && !result.token.scopes.includes("api")) {
        result.warnings.push(
          `The token's scopes are ${result.token.scopes.join(", ") || "none"}. Opening merge requests needs api: create a new token with that scope.`,
        );
      }
      const expires = result.token?.expiresAt ? Date.parse(result.token.expiresAt) : NaN;
      if (Number.isFinite(expires) && expires - Date.now() < EXPIRY_WARNING_MS) {
        result.warnings.push(`The token expires on ${result.token?.expiresAt ?? ""}.`);
      }

      try {
        const bySlug = new Map(repos.map((repo) => [repo.slug.toLowerCase(), repo.source]));
        const projects = await directory.listProjects({
          ...(search && { search }),
          ...(readable && { scope: "all" }),
        });
        result.projects = projects.map((project) => {
          const source = bySlug.get(project.path.toLowerCase());
          return {
            slug: project.path,
            description: project.description,
            defaultBranch: project.defaultBranch,
            url: project.url,
            role: project.role,
            canPush: project.canPush,
            archived: project.archived,
            state: source === "added" ? "added" : source === "file" ? "catalog" : "available",
          };
        });
      } catch (error) {
        result.problem = explain(error);
      }
      return result;
    },

    async setRepo(userId, slug, added) {
      const project = added ? await lookup(userId, slug, "save") : null;
      await saveSelection(userId, slug, project);
    },

    perUser: typeof options.directory === "function",

    async discover(userId, catalog, query) {
      const limit = query.limit ?? 50;
      const afterId = Number(query.cursor ?? 0);
      try {
        const directory = await directoryFor(userId);
        if (!directory) {
          return {
            warning: options.plugin
              ? "Connect GitLab in Settings → Plugins to list your projects there."
              : "GitLab discovery unavailable. Check your GitLab connection in Agent Factory.",
          };
        }
        const page = await directory.listProjects({
          afterId,
          search: query.search,
          scope: query.scope,
          limit: limit + 1,
        });
        const saved = new Set(catalog.flatMap((tla) => tla.repos.map(pathFor)));
        const gitlab = page.slice(0, limit).flatMap((project) => {
          if (saved.has(project.path.toLowerCase())) return [];
          const blocked = blockedReason(project);
          return [
            { slug: project.path, ...(blocked ? { blocked } : { repo: "gitlab:" + project.path }) },
          ];
        });
        // Use the last scanned ID, even when every result on this page was already saved.
        const id = page[limit - 1]?.id;
        if (page.length > limit && (!id || !Number.isSafeInteger(id) || id <= afterId)) {
          return { gitlab, warning: "GitLab did not return a usable cursor. Narrow your search." };
        }
        return { gitlab, nextCursor: page.length > limit ? String(id) : null };
      } catch {
        return {
          warning:
            "GitLab discovery unavailable. Only saved repositories are shown. Check your connection and retry.",
        };
      }
    },

    async select(userId, slug, purpose) {
      const project = await lookup(userId, slug, purpose ?? "task");
      const find = async () => {
        const catalog = await store.listCatalogForUser(userId);
        const matches = catalog
          .flatMap((tla) => tla.repos)
          .filter((repo) => pathFor(repo) === slug.toLowerCase());
        if (matches.length > 1) {
          throw new HttpError(
            409,
            "conflict",
            "Multiple catalog entries match this project. Choose the exact TLA/repo.",
          );
        }
        return matches[0];
      };
      const existing = await find();
      // Reuse the real catalog entry, including its checks, read-only flag and branch overrides.
      if (existing?.readOnly && (await recheck(userId, [existing.id])).length)
        return { ...existing, readOnly: false };
      if (existing) return existing;
      await saveSelection(userId, slug, project);
      const selected = await find();
      if (!selected)
        throw new HttpError(409, "conflict", "Project selection changed. Refresh and retry.");
      return selected;
    },
  };
}
