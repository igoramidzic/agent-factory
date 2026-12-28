import {
  parseState,
  repositoryRequestsQuery,
  requestNumberSchema,
  ROUTES,
  usesPersonalGitLab,
  type ChatRequests,
  type Env,
  type Repo,
  type RepositoryRequestDetail,
  type RepositoryRequests,
  type RepositoryRequestsQuery,
  type RequestStatus,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import {
  githubProject,
  githubRequestStatuses,
  listGitHubRequests,
  readGitHubRequest,
} from "@af/scm-git";
import {
  gitlabRequestStatuses,
  listGitLabRequests,
  projectPath,
  readGitLabRequest,
} from "@af/scm-gitlab";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { READ_MS } from "./catalog";
import { HttpError } from "./errors";
import { parse, userOf } from "./http";
import type { Service } from "./service";
import type { TaskViews } from "./task-views";

export type TaskRequests = ReturnType<typeof taskRequests>;
type RequestTask = Pick<Task, "id" | "requesterId" | "repoId" | "tlaId" | "state" | "result"> & {
  options: Pick<Task["options"], "workflow">;
};

/** How long a request's state is believed before its host is asked again. */
const BELIEVED_MS = {
  open: 15_000,
  // It can be opened again.
  closed: 10 * 60_000,
  merged: Infinity,
};
/** Requests read in one query, and states kept in memory. */
const BATCH = 50;
const KEPT = 5000;

const missing = () => new HttpError(404, "not_found", "This repository lists no requests here.");
const requestParams = z.object({ number: requestNumberSchema });

/** The path in a request's own address: `group/project` of `/group/project/-/merge_requests/7`. */
const repositoryOf = (url: string) =>
  /^\/(.+?)\/(?:pull|(?:-\/)?merge_requests)\/\d+/.exec(new URL(url).pathname)?.[1] ?? "";

/**
 * Lists the pull or merge requests of a task's repository for the task's requester.
 * Reads follow the rules of private repository reads: GitHub only through the local
 * machine's own session, GitLab with the caller's token wherever people sign in with it.
 */
export function taskRequests(
  store: Pick<PgStore, "getAccessibleRepo" | "publishedBranch" | "pushedRequests">,
  env: Pick<
    Env,
    | "AF_PROFILE"
    | "AF_AUTH_PROVIDER"
    | "AF_GITHUB_ENABLED"
    | "AF_GITLAB_ENABLED"
    | "AF_GITLAB_SIGNIN"
    | "AF_GITLAB_PLUGIN"
    | "AF_SCM_GITLAB_URL"
    | "GITLAB_TOKEN"
  >,
  personalToken?: (userId: string) => Promise<string | null>,
) {
  const github =
    env.AF_PROFILE === "local" && env.AF_AUTH_PROVIDER === "local" && env.AF_GITHUB_ENABLED;
  const gitlab = env.AF_GITLAB_ENABLED && (usesPersonalGitLab(env) ? !!personalToken : true);
  const instance = env.AF_SCM_GITLAB_URL.replace(/\/+$/, "");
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
    return open(task.requesterId, repo);
  }
  async function open(userId: string, repo: Repo) {
    const on = provider(repo);
    if (!on) throw missing();
    if (on === "github") return { on, repo, home: "https://github.com/" } as const;
    // A missing or expired personal token must never fall back to the service account.
    const token = usesPersonalGitLab(env) ? await personalToken?.(userId) : env.GITLAB_TOKEN;
    if (!token)
      throw new HttpError(
        409,
        "gitlab_disconnected",
        env.AF_GITLAB_PLUGIN
          ? "Connect GitLab in Settings → Plugins to continue."
          : "Sign in with GitLab again to continue.",
      );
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

  /** What hosts last said, kept per person: GitLab answers each with their own token. */
  const known = new Map<string, { at: number; status: RequestStatus }>();
  const knownKey = (userId: string, repoId: string, number: number) =>
    [userId, repoId, number].join(" ");
  async function refresh(userId: string, repoId: string, numbers: number[], signal: AbortSignal) {
    const repo = await store.getAccessibleRepo(userId, repoId);
    if (!repo) return;
    const host = await open(userId, repo);
    for (let from = 0; from < numbers.length; from += BATCH) {
      const batch = numbers.slice(from, from + BATCH);
      const at = Date.now();
      const statuses =
        host.on === "github"
          ? await githubRequestStatuses(repo.slug, batch, signal)
          : await gitlabRequestStatuses(host.options, repo.slug, batch, signal);
      for (const status of statuses) {
        const key = knownKey(userId, repoId, status.number);
        // Set anew, so the ones read longest ago are the first to go.
        known.delete(key);
        if (status.url.startsWith(host.home)) known.set(key, { at, status });
      }
    }
    for (const key of known.keys()) {
      if (known.size <= KEPT) break;
      known.delete(key);
    }
  }

  return {
    /**
     * What someone's chats opened or pushed to, with its state on the host. A host that cannot
     * be read leaves the state it last told, or none: the link itself is the chat's own.
     */
    async ofChats(userId: string, signal: AbortSignal): Promise<ChatRequests> {
      const pushed = await store.pushedRequests(userId);
      const stale = new Map<string, Set<number>>();
      for (const { repoId, number, pushedAt } of pushed) {
        const last = known.get(knownKey(userId, repoId, number));
        if (
          last &&
          last.at > pushedAt.getTime() &&
          Date.now() - last.at < BELIEVED_MS[last.status.state]
        )
          continue;
        stale.set(repoId, (stale.get(repoId) ?? new Set()).add(number));
      }
      await Promise.allSettled(
        [...stale].map(([repoId, numbers]) => refresh(userId, repoId, [...numbers], signal)),
      );
      return {
        requests: pushed.map(({ chatId, repoId, provider, number, url, title }) => {
          const status = known.get(knownKey(userId, repoId, number))?.status;
          return {
            chatId,
            provider,
            repository: repositoryOf(url),
            ...(status ?? {
              number,
              url,
              title,
              state: null,
              draft: false,
              checks: null,
              additions: null,
              deletions: null,
            }),
          };
        }),
      };
    },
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

export function registerRequests(
  api: FastifyInstance,
  { store, ownTask, requests }: Service,
  views: TaskViews,
) {
  api.get(ROUTES.chatRequests, async (request): Promise<ChatRequests> =>
    requests ? requests.ofChats(userOf(request), AbortSignal.timeout(READ_MS)) : { requests: [] },
  );
  if (!requests) return;

  async function listable(request: FastifyRequest) {
    const task = await ownTask(request);
    if (!views.requestsProvider(task.repoId ? await store.getRepo(task.repoId) : null))
      throw missing();
    return task;
  }
  api.get("/tasks/:id/requests", async (request): Promise<RepositoryRequests> =>
    requests.list(
      await listable(request),
      parse(repositoryRequestsQuery, request.query),
      AbortSignal.timeout(READ_MS),
    ),
  );
  api.get("/tasks/:id/requests/:number", async (request): Promise<RepositoryRequestDetail> =>
    requests.read(
      await listable(request),
      parse(requestParams, request.params).number,
      AbortSignal.timeout(READ_MS),
    ),
  );
}
