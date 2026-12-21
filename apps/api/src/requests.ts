import {
  parseState,
  type Env,
  type Repo,
  type RepositoryRequestDetail,
  type RepositoryRequests,
  type RepositoryRequestsQuery,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import { githubProject, listGitHubRequests, readGitHubRequest } from "@af/scm-git";
import { listGitLabRequests, projectPath, readGitLabRequest } from "@af/scm-gitlab";
import { HttpError } from "./errors";

export type TaskRequests = ReturnType<typeof taskRequests>;
type RequestTask = Pick<Task, "id" | "requesterId" | "repoId" | "tlaId" | "state" | "result"> & {
  options: Pick<Task["options"], "workflow">;
};

/**
 * Lists the pull or merge requests of a task's repository for the task's requester.
 * Reads follow the rules of private repository reads: GitHub only through the local
 * machine's own session, GitLab with the caller's token wherever people sign in with it.
 */
export function taskRequests(
  store: Pick<PgStore, "getAccessibleRepo" | "publishedBranch">,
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
  const provider = (repo: Pick<Repo, "scmProvider">): RepositoryRequests["provider"] | undefined =>
    repo.scmProvider === "github" && github
      ? "github"
      : repo.scmProvider === "gitlab" && gitlab
        ? "gitlab"
        : undefined;

  /** Access is read again on every call: it can end while the panel is open. */
  async function host(task: RequestTask) {
    const repo = task.repoId && (await store.getAccessibleRepo(task.requesterId, task.repoId));
    if (!repo || repo.tlaId !== task.tlaId) throw missing();
    const on = provider(repo);
    if (!on) throw missing();
    if (on === "github") return { on, repo, home: "https://github.com/" } as const;
    // A missing or expired personal token must never fall back to the service account.
    const token = env.AF_GITLAB_SIGNIN ? await personalToken?.(task.requesterId) : env.GITLAB_TOKEN;
    if (!token)
      throw new HttpError(409, "gitlab_disconnected", "Sign in with GitLab again to continue.");
    const options = { url: env.AF_SCM_GITLAB_URL, token };
    return { on, repo, home: instance + "/", options } as const;
  }
  async function asked<T>(on: "github" | "gitlab", what: string, read: () => Promise<T>) {
    try {
      return await read();
    } catch {
      throw new HttpError(
        502,
        "requests_unavailable",
        on === "github"
          ? `GitHub did not ${what === "list" ? "list the pull requests" : "show the pull request"}. Retry in a moment.`
          : `GitLab did not ${what === "list" ? "list the merge requests" : "show the merge request"}. Retry in a moment.`,
      );
    }
  }
  /** The branch the task's own requests come from, once it has published one. */
  async function chatBranch(task: RequestTask): Promise<string | null> {
    if (task.result && "branch" in task.result) return task.result.branch;
    const state = parseState(task.state);
    return (
      state.pullRequest?.branch ??
      state.branch ??
      (task.options.workflow === "conversation" ? await store.publishedBranch(task.id) : null)
    );
  }

  return {
    /** The host that can list them, or nothing where this deployment cannot read it. */
    provider,
    async list(
      task: RequestTask,
      { state, cursor, scope }: RepositoryRequestsQuery,
      signal: AbortSignal,
    ): Promise<RepositoryRequests> {
      const at = await host(task);
      const branch = await chatBranch(task);
      if (scope === "chat" && !branch) {
        // Nothing published, so nothing to ask the host for.
        return {
          provider: at.on,
          url:
            at.on === "github"
              ? at.home + githubProject(at.repo.slug) + "/pulls"
              : at.home + projectPath(at.repo.slug, env.AF_SCM_GITLAB_URL) + "/-/merge_requests",
          counts: { open: 0, merged: 0, closed: 0, all: 0 },
          items: [],
          next: null,
          chatBranch: null,
        };
      }
      const filter = { state, cursor, ...(scope === "chat" && branch && { branch }) };
      const list = await asked(at.on, "list", () =>
        at.on === "github"
          ? listGitHubRequests(at.repo.slug, filter, signal)
          : listGitLabRequests(at.options, at.repo.slug, filter, signal),
      );
      // Links are opened by the browser: keep them on the host that was asked.
      return {
        ...list,
        ...(!list.url.startsWith(at.home) && { url: at.home }),
        items: list.items.filter((item) => item.url.startsWith(at.home)),
        chatBranch: branch,
      };
    },
    async read(
      task: RequestTask,
      number: number,
      signal: AbortSignal,
    ): Promise<RepositoryRequestDetail> {
      const at = await host(task);
      const detail = await asked(at.on, "show", () =>
        at.on === "github"
          ? readGitHubRequest(at.repo.slug, number, signal)
          : readGitLabRequest(at.options, at.repo.slug, number, signal),
      );
      if (!detail.url.startsWith(at.home)) throw missing();
      return {
        ...detail,
        runs: detail.runs.map(({ url, ...run }) => ({
          ...run,
          ...(url?.startsWith(at.home) && { url }),
        })),
      };
    },
  };
}
