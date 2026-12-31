import { GitLabError, usesPersonalGitLab, type Env, type GitLabPlugin, type Repo } from "@af/core";
import type { PgStore } from "@af/db";
import {
  gitlabGroupFilter,
  listGitLabRequests,
  listMyGitLabRequests,
  readGitLabActivity,
  readGitLabChanges,
  readGitLabLog,
  readGitLabRequest,
  ScmError,
} from "@af/scm-gitlab";
import { GITLAB_PROVIDER, type PersonalToken } from "./gitlab-accounts";
import { gitlabPath } from "./remotes";
import { failedLogs } from "./request-hosts";

/** One look at GitLab, with all the calls it takes. */
const LOOK_MS = 30_000;

type TurnGitLab =
  | { plugin: "disconnected"; checkAccess?: undefined }
  | {
      plugin: GitLabPlugin;
      /** The account can be disconnected or replaced while the model works. */
      checkAccess(): Promise<void>;
    };

/** Merge requests for the agent of someone's own chat, wherever they are on GitLab. */
export interface ChatGitLab {
  /** Undefined where the person has no account to read with and cannot connect one. */
  open(
    userId: string,
    repos?: Pick<Repo, "scmProvider" | "slug">[],
  ): Promise<TurnGitLab | undefined>;
}

/**
 * Reads with the account of the person who asks, or not at all: a token that others share could
 * show them what is not theirs to see. Undefined where a deployment has only such a token.
 */
export function chatGitLab(
  store: Pick<PgStore, "getScmAccountForUser" | "listReposForUser">,
  env: Pick<
    Env,
    | "AF_GITLAB_ENABLED"
    | "AF_GITLAB_SIGNIN"
    | "AF_GITLAB_PLUGIN"
    | "AF_SCM_GITLAB_URL"
    | "AF_SCM_GITLAB_GROUPS"
  >,
  personalToken?: PersonalToken,
  /** The same, asking GitLab whether it still takes it. A turn starts with this. */
  confirmedToken = personalToken,
): ChatGitLab | undefined {
  if (!env.AF_GITLAB_ENABLED || !usesPersonalGitLab(env) || !personalToken || !confirmedToken)
    return undefined;
  const url = env.AF_SCM_GITLAB_URL.replace(/\/+$/, "");
  const inGroups = gitlabGroupFilter(env.AF_SCM_GITLAB_GROUPS);

  return {
    async open(userId, repos = []) {
      if (!(await confirmedToken(userId)))
        return env.AF_GITLAB_PLUGIN ? { plugin: "disconnected" } : undefined;
      let account: string | undefined;
      /** Tokens are renewed as they run out, so the account is what has to stay the same. */
      async function credentials() {
        const token = await personalToken!(userId);
        const now = token && (await store.getScmAccountForUser(userId, GITLAB_PROVIDER))?.subject;
        if (!now || (account !== undefined && account !== now))
          throw new GitLabError("disconnected");
        account = now;
        return { url, token };
      }
      /** As pickers and searches do: projects in the groups, and those in the person's catalog. */
      async function coverage() {
        if (!env.AF_SCM_GITLAB_GROUPS.length) return inGroups;
        const saved = new Set(
          (await store.listReposForUser(userId))
            .filter(({ scmProvider }) => scmProvider === "gitlab")
            .map((entry) => gitlabPath(entry, url)?.toLowerCase()),
        );
        return (path: string) => inGroups(path) || saved.has(path.toLowerCase());
      }
      async function look<T>(
        signal: AbortSignal,
        read: (
          options: Awaited<ReturnType<typeof credentials>>,
          signal: AbortSignal,
          covers: (path: string) => boolean,
        ) => Promise<T>,
      ): Promise<T> {
        try {
          const options = await credentials();
          const limit = AbortSignal.any([signal, AbortSignal.timeout(LOOK_MS)]);
          return await read(options, limit, await coverage());
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof GitLabError) throw error;
          const status = error instanceof ScmError ? error.status : undefined;
          throw new GitLabError(
            status === 401
              ? "disconnected"
              : status === 403 || status === 404
                ? "missing"
                : "unavailable",
          );
        }
      }
      // The agent passes links on, so they have to lead to the host that was asked.
      const onHost = (link: string) => link.startsWith(url + "/");

      const plugin: GitLabPlugin = {
        projects: repos
          .filter(({ scmProvider }) => scmProvider === "gitlab")
          .flatMap((repo) => gitlabPath(repo, url) ?? []),
        get used() {
          return account !== undefined;
        },
        list: ({ project, role, state, cursor }, signal) =>
          look(signal, async (options, limit, covers) => {
            if (project && !covers(project)) throw new GitLabError("uncovered");
            const filter = { state, cursor: cursor ?? undefined };
            if (role === "anyone") {
              if (!project) throw new GitLabError("missing");
              const { items, counts, next } = await listGitLabRequests(
                options,
                project,
                filter,
                limit,
              );
              return {
                items: items.filter((mr) => onHost(mr.url)).map((mr) => ({ ...mr, project })),
                count: counts[state],
                next,
              };
            }
            const mine = await listMyGitLabRequests(
              options,
              { ...filter, role, project: project ?? undefined },
              limit,
            );
            const items = mine.items.filter((mr) => onHost(mr.url) && covers(mr.project));
            return { ...mine, items, leftOut: mine.items.length - items.length };
          }),
        read: (project, number, signal) =>
          look(signal, async (options, limit, covers) => {
            if (!covers(project)) throw new GitLabError("uncovered");
            let jobsHidden = false;
            const activity = readGitLabActivity(options, project, number, limit).catch(
              (error: unknown) => {
                // The pipeline of a fork can be hidden from someone who sees the request.
                if (!(error instanceof ScmError && [403, 404].includes(error.status ?? 0)))
                  throw error;
                jobsHidden = true;
                return readGitLabActivity(options, project, number, limit, { checks: false });
              },
            );
            const [detail, found] = await Promise.all([
              readGitLabRequest(options, project, number, limit),
              activity,
            ]);
            if (!found || !onHost(detail.url)) throw new GitLabError("missing");
            return {
              detail,
              activity: found,
              jobsHidden,
              logs: await failedLogs(found, (log) => readGitLabLog(options, log, limit)),
            };
          }),
        changes: (project, number, signal) =>
          look(signal, async (options, limit, covers) => {
            if (!covers(project)) throw new GitLabError("uncovered");
            return readGitLabChanges(options, project, number, limit);
          }),
      };
      return {
        plugin,
        async checkAccess() {
          if (account !== undefined) await credentials();
        },
      };
    },
  };
}
