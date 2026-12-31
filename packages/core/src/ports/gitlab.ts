import type { RequestActivity } from "../request-activity";
import type { ChangedFile } from "../review-diff";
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

/** What a merge request changes, as of its newest push. */
export interface GitLabChanges {
  /** Its newest commit. Null for a request that changes nothing. */
  head: string | null;
  files: ChangedFile[];
  /** GitLab did not send all of the files. */
  partial: boolean;
}

/** Merge requests as the user's own account sees them. It can change nothing. */
export interface GitLabPlugin {
  /** The paths of the chat's repositories that are on GitLab. */
  projects?: string[];
  /** The turn has turned to GitLab, so what it says may rest on what it read there. */
  readonly used: boolean;
  list(query: GitLabListQuery, signal: AbortSignal): Promise<GitLabList>;
  read(project: string, number: number, signal: AbortSignal): Promise<GitLabRequestRead>;
  changes(project: string, number: number, signal: AbortSignal): Promise<GitLabChanges>;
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
