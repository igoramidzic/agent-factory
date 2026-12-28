import type { RequestActivity } from "../request-activity";
import type { RepositoryRequest, RepositoryRequestDetail, RequestState } from "../request-contract";

/** Whose merge requests: everyone's in a project, or those that the user has a part in. */
export const GITLAB_ROLES = ["anyone", "author", "reviewer", "assignee"] as const;

export interface GitLabListQuery {
  /** `group/project`. Null for all projects, which only a part of the user's own allows. */
  project: string | null;
  role: (typeof GITLAB_ROLES)[number];
  state: RequestState;
  cursor: string | null;
}
export interface GitLabList {
  items: (RepositoryRequest & { project: string })[];
  /** How many there are in all. */
  count: number;
  next: string | null;
  /** Requests of this page in projects that this deployment does not cover. */
  leftOut?: number;
}
export interface GitLabRequestRead {
  detail: RepositoryRequestDetail;
  activity: RequestActivity;
  /** GitLab did not show the pipeline's jobs, as with some forks. */
  jobsHidden?: boolean;
  /** Filtered lines of the jobs that failed. */
  logs: { name: string; lines: string[] }[];
}

/** Merge requests as the user's own account sees them. It can change nothing. */
export interface GitLabPlugin {
  /** The path of the repository that the chat works in, where that is on GitLab. */
  project?: string | undefined;
  /** The turn has turned to GitLab, so what it says may rest on what it read there. */
  readonly used: boolean;
  list(query: GitLabListQuery, signal: AbortSignal): Promise<GitLabList>;
  read(project: string, number: number, signal: AbortSignal): Promise<GitLabRequestRead>;
}

const errors = {
  missing:
    "GitLab shows no such project or merge request to the user. The path may be wrong, or their account has no access.",
  uncovered: "That project is outside the GitLab groups that chats here may read.",
  disconnected:
    "The user's GitLab account can no longer be used. They can connect it again in Settings > Plugins > GitLab, or sign in again where GitLab is the sign-in.",
  unavailable: "GitLab did not answer. Say so, and that they can try again later.",
};
export class GitLabError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(errors[code]);
  }
}
