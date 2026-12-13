/**
 * Source control on GitLab (gitlab.com or a self-managed instance), with one
 * access token.
 *
 * Two halves:
 *
 *  - git: reading and publishing go through the plain git adapter
 *    (packages/scm-git), so a sandbox still clones from a bundle and never holds a
 *    credential. Over HTTPS the token authenticates git as well; with an SSH URL
 *    template git uses this machine's own key and the token is for the API only.
 *  - API: merge requests (open, read, update, comment, reviewers) through
 *    GitLab's REST API, version 4.
 *
 * The port speaks of pull requests; here each one is a merge request, and its
 * number is the merge request's `iid` (the `!12` people see).
 */

import type {
  OpenPullRequestInput,
  PullRequest,
  PullRequestInfo,
  RepoInfo,
  ReviewerRequestResult,
  ScmProvider,
} from "@af/core";
import { createGitScm } from "@af/scm-git";

export interface GitLabScmOptions {
  /** The instance: `https://gitlab.com`, or a self-managed one, with its path if it has one. */
  url: string;
  /** A personal, project or group access token with the `api` scope. */
  token: string;
  /** read-only: `canWrite` is false and every write method throws. */
  mode: "read-write" | "read-only";
  /** Where the git mirrors live: `<dataDir>/repos`. */
  dataDir: string;
  /**
   * How a project path becomes a git remote. Default: `<url>/{slug}.git`, over
   * HTTPS with the token. Set `git@gitlab.example.com:{slug}.git` to use this
   * machine's SSH key for git instead.
   */
  gitUrlTemplate?: string | undefined;
  /** Who the pushed commits are by. Default: this machine's git identity. */
  author?: { name?: string | undefined; email?: string | undefined };
  /** The git binary. */
  git?: string;
  fetchTtlMs?: number;
  fetch?: typeof fetch;
}

export class ScmError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ScmError";
    this.status = status;
  }
}

interface MergeRequestPayload {
  iid: number;
  web_url: string;
  title: string;
  state: string;
  draft?: boolean;
  work_in_progress?: boolean;
  source_branch: string;
  target_branch: string;
  sha?: string | null;
  source_project_id?: number | null;
  target_project_id?: number | null;
  author?: { username: string } | null;
  reviewers?: { id: number; username: string }[];
}

const DRAFT_PREFIX = "Draft: ";

function isDraft(mr: MergeRequestPayload): boolean {
  return mr.draft ?? mr.work_in_progress ?? false;
}

function toPullRequestInfo(mr: MergeRequestPayload): PullRequestInfo {
  return {
    number: mr.iid,
    url: mr.web_url,
    title: mr.title,
    // `locked` is a merge request in the middle of being merged.
    state: mr.state === "opened" ? "open" : mr.state === "merged" ? "merged" : "closed",
    draft: isDraft(mr),
    headBranch: mr.source_branch,
    headSha: mr.sha ?? "",
    baseBranch: mr.target_branch,
    sameRepo:
      typeof mr.source_project_id === "number" && mr.source_project_id === mr.target_project_id,
    authorLogin: mr.author?.username ?? null,
  };
}

function toPullRequest(mr: MergeRequestPayload): PullRequest {
  return { number: mr.iid, url: mr.web_url, authorLogin: mr.author?.username ?? null };
}

/**
 * The project a catalog slug names, as GitLab's `group/subgroup/name`. The slug is
 * that path, or a clone URL of the project.
 */
export function projectPath(slug: string, instanceUrl = "https://gitlab.com"): string {
  let path = slug;
  const scp = /^[\w.-]+@[\w.-]+:(.+)$/.exec(slug);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(slug)) {
    const url = new URL(slug);
    path = url.pathname;
    // An instance served under a path (https://host/gitlab) has it in its clone URLs too.
    const prefix = new URL(instanceUrl).pathname.replace(/\/+$/, "");
    if (/^https?:$/.test(url.protocol) && prefix && path.startsWith(`${prefix}/`)) {
      path = path.slice(prefix.length);
    }
  } else if (scp?.[1]) {
    path = scp[1];
  } else if (/^(?:[/~.]|[A-Za-z]:[\\/])/.test(slug)) {
    throw new ScmError(
      `"${slug}" is a path on this machine, not a GitLab project. Give it \`scmProvider: git\` in the catalog.`,
    );
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  if (!/^[^/\s]+(?:\/[^/\s]+)+$/.test(path)) {
    throw new ScmError(`Invalid GitLab project "${slug}": expected "group/name".`);
  }
  return path;
}

/**
 * Environment that makes git send the token to `origin` and nowhere else. It is
 * configuration for one command: nothing is written to disk, and the token is in
 * no command line.
 */
export function gitAuthEnv(origin: string, token: string): Record<string, string> {
  const basic = Buffer.from(`oauth2:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${origin.replace(/\/+$/, "")}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}

function describeBody(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const record = body as Record<string, unknown>;
  const detail = record.message ?? record.error_description ?? record.error;
  if (detail === undefined) return "";
  return typeof detail === "string" ? detail : JSON.stringify(detail);
}

export function createGitLabScm(options: GitLabScmOptions): ScmProvider {
  const instance = options.url.replace(/\/+$/, "");
  const apiBase = `${instance}/api/v4`;
  const canWrite = options.mode === "read-write";
  const doFetch = options.fetch ?? fetch;

  const gitUrlTemplate = options.gitUrlTemplate ?? `${instance}/{slug}.git`;
  const overHttp = /^https?:\/\//i.test(gitUrlTemplate);
  const transport = createGitScm({
    id: "gitlab",
    dataDir: options.dataDir,
    urlTemplate: gitUrlTemplate,
    mode: options.mode,
    ...(options.author ? { author: options.author } : {}),
    ...(options.git ? { git: options.git } : {}),
    ...(options.fetchTtlMs === undefined ? {} : { fetchTtlMs: options.fetchTtlMs }),
    ...(overHttp
      ? { env: gitAuthEnv(new URL(gitUrlTemplate.replace("{slug}", "x")).origin, options.token) }
      : {}),
  });

  /** The git remote for a slug: the project path goes into the template. */
  const remote = (slug: string): string => projectPath(slug, instance);

  async function api<T>(
    operation: string,
    project: string,
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(`${apiBase}${path}`, {
        method,
        headers: {
          Accept: "application/json",
          "PRIVATE-TOKEN": options.token,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      throw new ScmError(
        `GitLab ${operation} failed for ${project}: could not reach ${apiBase} (${cause instanceof Error ? cause.message : String(cause)}).`,
        undefined,
        { cause: error },
      );
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const hint =
        response.status === 401
          ? " Check GITLAB_TOKEN: it must be valid and have the api scope."
          : response.status === 403
            ? " The token's user needs the Developer role on the project, and the token the api scope."
            : "";
      throw new ScmError(
        `GitLab ${operation} failed for ${project}: ${describeBody(parsed) || `HTTP ${response.status}`}.${hint}`,
        response.status,
      );
    }
    if (parsed === undefined) {
      // A sign-in page or a proxy's answer, not the API.
      throw new ScmError(
        `GitLab ${operation} failed for ${project}: ${apiBase} did not answer with JSON. Check AF_SCM_GITLAB_URL.`,
        response.status,
      );
    }
    return parsed as T;
  }

  function requireWrite(operation: string): void {
    if (!canWrite) {
      throw new ScmError(
        `The GitLab adapter is configured read-only; ${operation} is not allowed. Use mode "read-write" to publish.`,
      );
    }
  }

  const projectRoute = (project: string): string => `/projects/${encodeURIComponent(project)}`;
  const mrRoute = (project: string, iid: number): string =>
    `${projectRoute(project)}/merge_requests/${iid}`;

  function getMergeRequest(
    operation: string,
    project: string,
    iid: number,
  ): Promise<MergeRequestPayload> {
    return api<MergeRequestPayload>(operation, project, "GET", mrRoute(project, iid));
  }

  return {
    id: "gitlab",
    canWrite,
    opensPullRequests: true,

    async getRepo(slug): Promise<RepoInfo> {
      const project = projectPath(slug, instance);
      const data = await api<{
        default_branch?: string | null;
        visibility?: string;
        description?: string | null;
      }>("getRepo", project, "GET", projectRoute(project));
      if (!data.default_branch) {
        throw new ScmError(`GitLab project ${project} has no default branch: is it empty?`);
      }
      return {
        defaultBranch: data.default_branch,
        isPrivate: data.visibility !== "public",
        description: data.description ?? "",
      };
    },

    getBranchHead: (slug, branch) => transport.getBranchHead(remote(slug), branch),
    getCloneAccess: (slug) => transport.getCloneAccess(remote(slug)),
    publishBranch: (slug, input) => transport.publishBranch(remote(slug), input),

    async openPullRequest(slug, input: OpenPullRequestInput): Promise<PullRequest> {
      requireWrite("openPullRequest");
      const project = projectPath(slug, instance);
      const query = new URLSearchParams({
        state: "opened",
        source_branch: input.head,
        target_branch: input.base,
        per_page: "1",
      });
      const existing = await api<MergeRequestPayload[]>(
        "openPullRequest",
        project,
        "GET",
        `${projectRoute(project)}/merge_requests?${query.toString()}`,
      );
      const found = existing[0];
      if (found) return toPullRequest(found);

      const created = await api<MergeRequestPayload>(
        "openPullRequest",
        project,
        "POST",
        `${projectRoute(project)}/merge_requests`,
        {
          source_branch: input.head,
          target_branch: input.base,
          // GitLab keeps the draft state in the title.
          title: input.draft ? `${DRAFT_PREFIX}${input.title}` : input.title,
          description: input.body,
        },
      );
      return toPullRequest(created);
    },

    async getPullRequest(slug, prNumber): Promise<PullRequestInfo | null> {
      const project = projectPath(slug, instance);
      try {
        return toPullRequestInfo(await getMergeRequest("getPullRequest", project, prNumber));
      } catch (error) {
        if (error instanceof ScmError && error.status === 404) return null;
        throw error;
      }
    },

    async listOpenPullRequests(slug, limit): Promise<PullRequestInfo[]> {
      const project = projectPath(slug, instance);
      const query = new URLSearchParams({
        state: "opened",
        order_by: "updated_at",
        sort: "desc",
        per_page: String(Math.max(1, Math.min(limit, 100))),
      });
      const data = await api<MergeRequestPayload[]>(
        "listOpenPullRequests",
        project,
        "GET",
        `${projectRoute(project)}/merge_requests?${query.toString()}`,
      );
      return data.map(toPullRequestInfo);
    },

    async updatePullRequest(slug, prNumber, patch): Promise<void> {
      requireWrite("updatePullRequest");
      const project = projectPath(slug, instance);
      const body: Record<string, unknown> = {};
      if (patch.body !== undefined) body.description = patch.body;
      if (patch.title !== undefined) {
        // A new title must not quietly mark a draft as ready.
        const current = await getMergeRequest("updatePullRequest", project, prNumber);
        body.title =
          isDraft(current) && !/^\s*(?:\[draft\]|draft:|\(draft\))/i.test(patch.title)
            ? `${DRAFT_PREFIX}${patch.title}`
            : patch.title;
      }
      if (Object.keys(body).length === 0) return;
      await api<unknown>("updatePullRequest", project, "PUT", mrRoute(project, prNumber), body);
    },

    async commentOnPullRequest(slug, prNumber, body): Promise<void> {
      requireWrite("commentOnPullRequest");
      const project = projectPath(slug, instance);
      await api<unknown>(
        "commentOnPullRequest",
        project,
        "POST",
        `${mrRoute(project, prNumber)}/notes`,
        { body },
      );
    },

    async requestReviewers(slug, prNumber, logins): Promise<ReviewerRequestResult> {
      requireWrite("requestReviewers");
      const project = projectPath(slug, instance);
      const mr = await getMergeRequest("requestReviewers", project, prNumber);
      const author = mr.author?.username.toLowerCase();
      const reviewerIds = new Set((mr.reviewers ?? []).map((reviewer) => reviewer.id));
      const result: ReviewerRequestResult = { requested: [], skipped: [] };

      for (const login of logins) {
        if (login.toLowerCase() === author) {
          result.skipped.push({ login, reason: "is the merge request author" });
          continue;
        }
        const users = await api<{ id: number; username: string }[]>(
          "requestReviewers",
          project,
          "GET",
          `/users?${new URLSearchParams({ username: login }).toString()}`,
        );
        const user = users[0];
        if (!user) {
          result.skipped.push({ login, reason: "is not a user on this GitLab" });
          continue;
        }
        try {
          const updated = await api<MergeRequestPayload>(
            "requestReviewers",
            project,
            "PUT",
            mrRoute(project, prNumber),
            { reviewer_ids: [...reviewerIds, user.id] },
          );
          // GitLab drops a reviewer it does not accept (not a member; a second
          // one on a plan that allows one) without an error.
          if ((updated.reviewers ?? []).some((reviewer) => reviewer.id === user.id)) {
            reviewerIds.add(user.id);
            result.requested.push(login);
          } else {
            result.skipped.push({ login, reason: "GitLab did not accept them as a reviewer" });
          }
        } catch (error) {
          if (!(error instanceof ScmError) || error.status === undefined || error.status >= 500) {
            throw error;
          }
          result.skipped.push({ login, reason: error.message.slice(0, 200) });
        }
      }
      return result;
    },
  };
}
