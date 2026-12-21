import type { Env, Repo, RepositoryRequests, RepositoryRequestsQuery, Task } from "@af/core";
import type { PgStore } from "@af/db";
import { listGitHubRequests } from "@af/scm-git";
import { listGitLabRequests } from "@af/scm-gitlab";
import { HttpError } from "./errors";

export type TaskRequests = ReturnType<typeof taskRequests>;

/**
 * Lists the pull or merge requests of a task's repository for the task's requester.
 * Reads follow the rules of private repository reads: GitHub only through the local
 * machine's own session, GitLab with the caller's token wherever people sign in with it.
 */
export function taskRequests(
  store: Pick<PgStore, "getAccessibleRepo">,
  env: Pick<
    Env,
    | "AF_PROFILE"
    | "AF_AUTH_PROVIDER"
    | "AF_GITHUB_ENABLED"
    | "AF_GITLAB_ENABLED"
    | "AF_GITLAB_SIGNIN"
    | "AF_SCM_GITLAB_URL"
    | "GITLAB_TOKEN"
  >,
  personalToken?: (userId: string) => Promise<string | null>,
) {
  const github =
    env.AF_PROFILE === "local" && env.AF_AUTH_PROVIDER === "local" && env.AF_GITHUB_ENABLED;
  const gitlab = env.AF_GITLAB_ENABLED && (env.AF_GITLAB_SIGNIN ? !!personalToken : true);
  const instance = env.AF_SCM_GITLAB_URL.replace(/\/+$/, "");
  const missing = () => new HttpError(404, "not_found", "This repository lists no requests here.");
  return {
    /** The host that can list them, or nothing where this deployment cannot read it. */
    provider(repo: Pick<Repo, "scmProvider">): RepositoryRequests["provider"] | undefined {
      if (repo.scmProvider === "github" && github) return "github";
      if (repo.scmProvider === "gitlab" && gitlab) return "gitlab";
      return undefined;
    },
    async list(
      task: Pick<Task, "requesterId" | "repoId" | "tlaId">,
      query: RepositoryRequestsQuery,
      signal: AbortSignal,
    ): Promise<RepositoryRequests> {
      // Access is read again on every page: it can end while the panel is open.
      const repo = task.repoId && (await store.getAccessibleRepo(task.requesterId, task.repoId));
      if (!repo || repo.tlaId !== task.tlaId) throw missing();
      const provider = this.provider(repo);
      if (!provider) throw missing();
      let token: string | null | undefined;
      if (provider === "gitlab") {
        // A missing or expired personal token must never fall back to the service account.
        token = env.AF_GITLAB_SIGNIN ? await personalToken?.(task.requesterId) : env.GITLAB_TOKEN;
        if (!token)
          throw new HttpError(409, "gitlab_disconnected", "Sign in with GitLab again to continue.");
      }
      let list: RepositoryRequests;
      try {
        list =
          provider === "github"
            ? await listGitHubRequests(repo.slug, query, signal)
            : await listGitLabRequests(
                { url: env.AF_SCM_GITLAB_URL, token: token! },
                repo.slug,
                query,
                signal,
              );
      } catch {
        throw new HttpError(
          502,
          "requests_unavailable",
          provider === "github"
            ? "GitHub did not list the pull requests. Retry in a moment."
            : "GitLab did not list the merge requests. Retry in a moment.",
        );
      }
      // Links are opened by the browser: keep them on the host that was asked.
      const home = provider === "github" ? "https://github.com/" : instance + "/";
      return {
        ...list,
        ...(!list.url.startsWith(home) && { url: home }),
        items: list.items.filter((item) => item.url.startsWith(home)),
      };
    },
  };
}
