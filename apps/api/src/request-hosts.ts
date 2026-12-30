import {
  chatCapabilities,
  failedChecks,
  usesPersonalGitLab,
  type Env,
  type ListedRequest,
  type Repo,
  type RequestActivity,
  type RequestReply,
} from "@af/core";
import type { PgStore } from "@af/db";
import {
  githubIdentity,
  ownGitHubRequests,
  readGitHubActivity,
  readGitHubLog,
  replyOnGitHub,
} from "@af/scm-git";
import {
  ownGitLabRequests,
  gitlabIdentity,
  readGitLabActivity,
  readGitLabLog,
  replyOnGitLab,
} from "@af/scm-gitlab";
import type { PersonalToken } from "./gitlab-accounts";

/** One repository's open requests, read and answered as one person. */
export interface RequestHost {
  repo: Repo;
  provider: "github" | "gitlab";
  site: string;
  /** The repository as its publications name it: see PublicationTransport.identity. */
  repository: string;
  /** The person's own open requests whose branch is in this repository. */
  own(signal: AbortSignal): Promise<ListedRequest[]>;
  read(number: number, signal: AbortSignal): Promise<RequestActivity | null>;
  /** What the logs of the failed checks say, as far as they can be read. */
  logs(
    activity: RequestActivity,
    signal: AbortSignal,
  ): Promise<{ name: string; lines: string[] }[]>;
  reply(
    number: number,
    reply: Pick<RequestReply, "thread" | "body">,
    signal: AbortSignal,
  ): Promise<{ url: string | null } | "rejected">;
}

export interface RequestHosts {
  /** Whether chats here can work on the open requests of such a repository. */
  covers(repo: Pick<Repo, "scmProvider" | "readOnly">): boolean;
  /** Access is checked again on every call. Null when the person has none, or no sign-in. */
  open(userId: string, repoId: string): Promise<RequestHost | null>;
}

const LOGS = 3;

/** What the logs of the first failed checks say. One that cannot be read is left out. */
export async function failedLogs(
  activity: RequestActivity,
  read: (log: string) => Promise<string[]>,
): Promise<{ name: string; lines: string[] }[]> {
  const failed = failedChecks(activity).filter((check) => check.log !== null);
  const found = await Promise.all(
    failed.slice(0, LOGS).map(async ({ name, log }) => ({
      name,
      // The names alone still say which checks failed.
      lines: await read(log!).catch(() => []),
    })),
  );
  return found.filter(({ lines }) => lines.length);
}

/**
 * Open requests are someone's own only where the account that reads them is theirs: GitHub
 * through this machine's session, GitLab through a personal account or, on one's own machine,
 * the configured token. A token that a deployment shares belongs to nobody in particular.
 */
export function requestHosts(
  store: Pick<PgStore, "getAccessibleRepo">,
  env: Env,
  personalToken?: PersonalToken,
): RequestHosts {
  const { publishes } = chatCapabilities(env);
  const local = env.AF_AUTH_PROVIDER === "local";
  const url = env.AF_SCM_GITLAB_URL.replace(/\/+$/, "");
  const token = async (userId: string) =>
    usesPersonalGitLab(env)
      ? ((await personalToken?.(userId)) ?? null)
      : local
        ? (env.GITLAB_TOKEN ?? null)
        : null;
  const covers: RequestHosts["covers"] = ({ scmProvider, readOnly }) =>
    !readOnly &&
    publishes.includes(scmProvider) &&
    (scmProvider === "github" ||
      (scmProvider === "gitlab" && (usesPersonalGitLab(env) ? !!personalToken : local)));

  const logs =
    (read: (log: string, signal: AbortSignal) => Promise<string[]>): RequestHost["logs"] =>
    (activity, signal) =>
      failedLogs(activity, (log) => read(log, signal));

  return {
    covers,
    async open(userId, repoId) {
      const repo = await store.getAccessibleRepo(userId, repoId);
      if (!repo || !covers(repo)) return null;
      const { slug } = repo;
      if (repo.scmProvider === "github")
        return {
          repo,
          provider: "github",
          site: "https://github.com",
          repository: githubIdentity(slug),
          own: (signal) => ownGitHubRequests(slug, signal),
          read: (number, signal) => readGitHubActivity(slug, number, signal),
          logs: logs((log, signal) => readGitHubLog(slug, log, signal)),
          reply: (number, reply, signal) => replyOnGitHub(slug, number, reply, signal),
        };
      const personal = await token(userId);
      if (!personal) return null;
      const options = { url, token: personal };
      return {
        repo,
        provider: "gitlab",
        site: url,
        repository: gitlabIdentity(slug, url),
        own: (signal) => ownGitLabRequests(options, slug, signal),
        read: (number, signal) => readGitLabActivity(options, slug, number, signal),
        logs: logs((log, signal) => readGitLabLog(options, log, signal)),
        reply: (number, reply, signal) => replyOnGitLab(options, slug, number, reply, signal),
      };
    },
  };
}
