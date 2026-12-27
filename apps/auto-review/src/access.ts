/** What is reviewed, and the account that reads and comments on it. */

import {
  repositoryRequests,
  snapshotCache,
  type RepositoryAccess,
  type RepositorySnapshot,
  type RepositoryChoice,
} from "@af/core";
import { openGitHubRepository } from "@af/scm-git";
import { openGitLabRepository } from "@af/scm-gitlab";
import { githubChanges, githubHost } from "./github";
import { gitlabChanges, gitlabHost } from "./gitlab";
import type { ListChanges, ReviewHost } from "./host";
import type { Settings } from "./settings";

type Provider = ReviewHost["provider"];
export type ReviewAccess = ReturnType<typeof reviewAccess>;

export function reviewAccess(settings: Settings) {
  // Without a token GitLab refuses every look, and the admin app shows that.
  const gitlab = {
    url: settings.AF_SCM_GITLAB_URL,
    token: settings.AF_AUTO_REVIEW_GITLAB_TOKEN ?? "",
  };
  /** What the settings name. What is reviewed can have been picked in the admin app. */
  const scopes: RepositoryChoice = {
    gitlab: settings.AF_AUTO_REVIEW_GITLAB,
    github: settings.AF_AUTO_REVIEW_GITHUB,
  };
  const changes: Record<Provider, ListChanges> = {
    gitlab: gitlabChanges(gitlab),
    github: githubChanges,
  };
  const cached = snapshotCache();

  return {
    scopes,
    changes,
    host: (provider: Provider, project: string): ReviewHost =>
      provider === "github" ? githubHost(project) : gitlabHost(gitlab, project),

    /** The code at one commit. The host checks the account's access at each read. */
    code(provider: Provider, project: string, sha: string, signal: AbortSignal): RepositoryAccess {
      const { metrics, request } = repositoryRequests(signal);
      const read = (ref: string) =>
        provider === "github"
          ? openGitHubRepository(project, ref, signal, request)
          : openGitLabRepository(gitlab, project, ref, signal, request);
      const key = (...of: unknown[]) => JSON.stringify([provider, project, sha, ...of]);
      let opened: Promise<RepositorySnapshot> | undefined;
      return {
        metrics,
        async open() {
          const snapshot = await (opened ??= read(sha).catch((error: unknown) => {
            // Let a later read try again after a brief outage.
            opened = undefined;
            throw error;
          }));
          return {
            revision: snapshot.revision,
            tree: (dir, recursive) =>
              cached(metrics, key(dir, recursive), () => snapshot.tree(dir, recursive)),
            blob: (id) => cached(metrics, key(id), () => snapshot.blob(id)),
          };
        },
        resolve: async (ref) => (await read(ref)).revision,
        authorize: () => Promise.resolve(),
      };
    },
  };
}
