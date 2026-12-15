/**
 * GitLab on a local factory: shows the person what their token is and what it can
 * reach, and lets them pick projects for tasks without editing the catalog file.
 *
 * Picked projects live in the person's own workspace (a TLA only they use), next
 * to whatever the catalog file lists. The token is the factory's one GITLAB_TOKEN,
 * which is why this exists only where there is one user: see main.ts.
 */

import type {
  AccountStore,
  CatalogTla,
  DirectoryStore,
  GitLabStatusResponse,
  WorkspaceRepo,
} from "@af/core";
import { ScmError, type GitLabDirectory, type GitLabProject } from "@af/scm-gitlab";
import { HttpError } from "./errors";

export interface GitLabConnectOptions {
  /** The instance, for saying where the factory looks even when it has no token. */
  url: string;
  /**
   * GitLab as the factory's one token sees it (null: GITLAB_TOKEN is not set), or,
   * where each person signs in with their own token, as that person's does.
   */
  directory: GitLabDirectory | null | ((userId: string) => Promise<GitLabDirectory | null>);
  /** What to tell someone for whom there is no token. Default: how to set GITLAB_TOKEN. */
  missingToken?: string;
  store: Pick<DirectoryStore, "listCatalogForUser"> & Pick<AccountStore, "syncWorkspace">;
  /** The catalog file in use, if any. */
  catalogPath: string | null;
}

export interface GitLabConnect {
  status(userId: string, search?: string): Promise<GitLabStatusResponse>;
  setRepo(userId: string, slug: string, added: boolean): Promise<void>;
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
export function nameProjects(
  repos: { slug: string; description: string; defaultBranch: string }[],
): WorkspaceRepo[] {
  const shortName = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1);
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const name = shortName(repo.slug).toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return repos.map((repo) => ({
    ...repo,
    name:
      (counts.get(shortName(repo.slug).toLowerCase()) ?? 0) > 1
        ? repo.slug.replaceAll("/", "-")
        : shortName(repo.slug),
  }));
}

function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/CERT|certificate|self.signed/i.test(message)) {
    return `${message} The API does not trust the certificate GitLab presented. Behind a TLS-inspecting proxy, start \`pnpm dev\` with NODE_EXTRA_CA_CERTS=/path/to/your-organisation-root.pem.`;
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ECONNRESET|UND_ERR/i.test(message)) {
    return `${message} Check AF_SCM_GITLAB_URL in .env. If GitLab is only reachable through a proxy, start \`pnpm dev\` with NODE_USE_ENV_PROXY=1 and HTTPS_PROXY set.`;
  }
  return message;
}

export function createGitLabConnect(options: GitLabConnectOptions): GitLabConnect {
  const { store } = options;
  const directoryFor = async (userId: string): Promise<GitLabDirectory | null> =>
    typeof options.directory === "function" ? options.directory(userId) : options.directory;

  return {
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
        const projects = await directory.listProjects(search ? { search } : {});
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
      const directory = await directoryFor(userId);
      const catalog = await store.listCatalogForUser(userId);
      const current = (catalog.find(isWorkspace)?.repos ?? []).map((repo) => ({
        slug: repo.slug,
        description: repo.description,
        defaultBranch: repo.defaultBranch ?? "",
      }));
      const others = current.filter((repo) => repo.slug.toLowerCase() !== slug.toLowerCase());

      let next = others;
      if (added) {
        if (!directory) {
          throw new HttpError(
            409,
            "gitlab_not_connected",
            options.missingToken ?? "GITLAB_TOKEN is not set.",
          );
        }
        let project: GitLabProject | null;
        try {
          project = await directory.getProject(slug);
        } catch (error) {
          throw new HttpError(502, "gitlab_unavailable", explain(error));
        }
        if (!project) {
          throw new HttpError(
            404,
            "not_found",
            `GitLab has no project ${slug} that the token can see.`,
          );
        }
        if (!project.defaultBranch) {
          throw new HttpError(
            422,
            "empty_project",
            `${project.path} has no branch yet: push a first commit to it, then add it.`,
          );
        }
        next = [
          ...others,
          {
            slug: project.path,
            description: project.description,
            defaultBranch: project.defaultBranch,
          },
        ];
      }

      await store.syncWorkspace({
        userId,
        provider: PROVIDER,
        key: WORKSPACE_KEY,
        name: "GitLab",
        repos: nameProjects(next),
      });
    },
  };
}
