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
 *  - API: merge requests (open, read, update, comment, reviewers) and their
 *    discussions (threads, on the merge request or on a line of the diff)
 *    through GitLab's REST API, version 4.
 *
 * The port speaks of pull requests; here each one is a merge request, and its
 * number is the merge request's `iid` (the `!12` people see).
 */

import type {
  OpenPullRequestInput,
  PostedNote,
  PullRequest,
  PullRequestInfo,
  PullRequestThreads,
  RepoInfo,
  ReviewerRequestResult,
  ReviewThread,
  ScmProvider,
} from "@af/core";
import { createGitScm } from "@af/scm-git";
import { createGitLabApi, ScmError, type GitLabApi } from "./api";
import { checkPipeline, type HeadPipeline, type PipelineSecurity } from "./pipeline-security";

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
  /** Waits between looks at a merge request whose diff GitLab is still preparing. */
  sleep?: (ms: number) => Promise<void>;
}

interface MergeRequestPayload {
  description?: string;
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

interface ListedMergeRequest extends MergeRequestPayload {
  references?: { full?: string };
  updated_at: string;
  user_notes_count?: number;
  has_conflicts?: boolean;
  detailed_merge_status?: string;
  head_pipeline?: HeadPipeline | null;
}

export interface AuthoredMergeRequest extends PullRequestInfo {
  /** The full project path, including any subgroups. */
  project: string;
  updatedAt: string;
  hasComments?: boolean;
  hasConflicts?: boolean;
}

export interface MergeRequestChecks {
  hasConflicts: boolean;
  security?: PipelineSecurity;
}

export interface GitLabReviews {
  /** Open merge requests by the token owner or a named author. */
  listAuthored(authorLogin?: string): Promise<AuthoredMergeRequest[]>;
  listThreads(slug: string, number: number): Promise<ReviewThread[]>;
  /** Null when the listed merge request is no longer current. */
  inspect?(mr: AuthoredMergeRequest): Promise<MergeRequestChecks | null>;
}

interface NotePayload {
  id: number;
  body: string;
  created_at?: string;
  system: boolean;
  author?: { username: string } | null;
  resolvable?: boolean;
  resolved?: boolean;
  position?: {
    new_path?: string | null;
    new_line?: number | null;
    old_path?: string | null;
    old_line?: number | null;
  } | null;
}

interface DiscussionPayload {
  id: string;
  individual_note?: boolean;
  notes: NotePayload[];
}

interface DiffRefs {
  base_sha: string;
  head_sha: string;
  start_sha: string;
}

function toReviewThread(discussion: DiscussionPayload): ReviewThread {
  const first = discussion.notes[0];
  const position = first?.position;
  const path = position?.new_path ?? position?.old_path ?? null;
  const line = position?.new_line ?? position?.old_line ?? null;
  const resolvable = discussion.notes.filter((note) => note.resolvable);
  return {
    id: discussion.id,
    position: path && line ? { path, line } : null,
    resolvable: resolvable.length > 0,
    resolved: resolvable.length > 0 && resolvable.every((note) => note.resolved === true),
    notes: discussion.notes.map((note) => ({
      id: note.id,
      author: note.author?.username ?? "",
      body: note.body,
      ...(note.created_at && { createdAt: note.created_at }),
      system: note.system,
    })),
  };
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

const projectRoute = (project: string): string => `/projects/${encodeURIComponent(project)}`;
const mrRoute = (project: string, iid: number): string =>
  `${projectRoute(project)}/merge_requests/${iid}`;

async function listThreads(
  gitlab: GitLabApi,
  slug: string,
  prNumber: number,
  maxPages: number,
): Promise<ReviewThread[]> {
  const project = projectPath(slug, gitlab.instance);
  const all: ReviewThread[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await gitlab.request<DiscussionPayload[]>(
      `listThreads failed for ${project}`,
      "GET",
      `${mrRoute(project, prNumber)}/discussions?per_page=100&page=${page}`,
    );
    all.push(...data.map(toReviewThread));
    if (data.length < 100) break;
  }
  return all;
}

/** Read the project from the MR itself, without a project lookup for each result. */
function mergeRequestProject(instance: string, mr: ListedMergeRequest): string | null {
  if (!Number.isSafeInteger(mr.iid) || mr.iid <= 0 || typeof mr.web_url !== "string") return null;
  const prefix = `${instance}/`;
  const suffix = `/-/merge_requests/${mr.iid}`;
  if (!mr.web_url.startsWith(prefix) || !mr.web_url.endsWith(suffix)) return null;
  const project = mr.web_url.slice(prefix.length, -suffix.length);
  if (!/^\w[\w.-]*(?:\/\w[\w.-]*)+$/.test(project)) return null;
  const reference = mr.references?.full;
  if (reference !== undefined && reference !== `${project}!${mr.iid}`) return null;
  return project;
}

const hasConflicts = (mr: ListedMergeRequest) =>
  mr.has_conflicts === true || mr.detailed_merge_status === "conflict";

/** Keep both the global query and discussion reads bounded on large instances. */
export function createGitLabReviews(gitlab: GitLabApi): GitLabReviews {
  return {
    async listAuthored(authorLogin) {
      if (authorLogin !== undefined && !authorLogin.trim()) return [];
      const query = new URLSearchParams({
        ...(authorLogin
          ? { scope: "all", author_username: authorLogin }
          : { scope: "created_by_me" }),
        state: "opened",
        non_archived: "true",
        order_by: "updated_at",
        sort: "desc",
        per_page: "100",
      });
      const results = new Map<string, AuthoredMergeRequest>();
      for (let page = 1; page <= 2; page++) {
        query.set("page", String(page));
        const data = await gitlab.request<ListedMergeRequest[]>(
          "could not list authored merge requests",
          "GET",
          `/merge_requests?${query.toString()}`,
        );
        for (const mr of data) {
          if (!mr || typeof mr.updated_at !== "string") continue;
          const info = toPullRequestInfo(mr);
          if (info.state !== "open" || !info.sameRepo) continue;
          if (typeof info.authorLogin !== "string" || !info.authorLogin.trim()) continue;
          if (authorLogin && info.authorLogin.toLowerCase() !== authorLogin.toLowerCase()) continue;
          const project = mergeRequestProject(gitlab.instance, mr);
          if (!project) continue;
          results.set(info.url, {
            ...info,
            project,
            updatedAt: mr.updated_at,
            hasComments: mr.user_notes_count !== 0,
            hasConflicts: hasConflicts(mr),
          });
        }
        if (data.length < 100) break;
      }
      return [...results.values()];
    },
    listThreads: (slug, number) => listThreads(gitlab, slug, number, 2),
    async inspect(mr) {
      // Reading one MR requests a mergeability check without forcing GitLab
      // to recalculate it for every project in the global listing.
      let current: ListedMergeRequest;
      try {
        current = await gitlab.request<ListedMergeRequest>(
          "could not inspect merge request",
          "GET",
          mrRoute(mr.project, mr.number),
        );
      } catch (error) {
        if (error instanceof ScmError && error.status === 404) return null;
        throw error;
      }
      const info = toPullRequestInfo(current);
      if (
        info.state !== "open" ||
        !info.sameRepo ||
        info.number !== mr.number ||
        info.url !== mr.url ||
        mergeRequestProject(gitlab.instance, current) !== mr.project ||
        info.authorLogin !== mr.authorLogin ||
        info.headBranch !== mr.headBranch ||
        info.baseBranch !== mr.baseBranch ||
        !info.headSha ||
        info.headSha !== mr.headSha
      )
        return null;

      const checks: MergeRequestChecks = { hasConflicts: hasConflicts(current) };
      const pipeline = current.head_pipeline;
      if (
        pipeline?.status === "failed" &&
        pipeline.sha === info.headSha &&
        (pipeline.project_id === undefined || pipeline.project_id === current.target_project_id)
      ) {
        const security = await checkPipeline(gitlab, mr.project, pipeline);
        if (security) checks.security = security;
      }
      return checks;
    },
  };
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

export function createGitLabScm(options: GitLabScmOptions): ScmProvider {
  const gitlab = createGitLabApi(options);
  const instance = gitlab.instance;
  const canWrite = options.mode === "read-write";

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

  const api = <T>(
    operation: string,
    project: string,
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> => gitlab.request<T>(`${operation} failed for ${project}`, method, path, body);

  function requireWrite(operation: string): void {
    if (!canWrite) {
      throw new ScmError(
        `The GitLab adapter is configured read-only; ${operation} is not allowed. Use mode "read-write" to publish.`,
      );
    }
  }

  function getMergeRequest(
    operation: string,
    project: string,
    iid: number,
  ): Promise<MergeRequestPayload> {
    return api<MergeRequestPayload>(operation, project, "GET", mrRoute(project, iid));
  }

  const sleep = options.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const noteUrl = (project: string, iid: number, noteId: number): string =>
    `${instance}/${project}/-/merge_requests/${iid}#note_${noteId}`;

  /**
   * The diff GitLab placed `headSha` in, once it has. Right after a push GitLab
   * still works on the merge request's new diff, and a comment placed on a line
   * of the old one is refused, or lands on the wrong line.
   */
  async function diffRefsAt(
    project: string,
    iid: number,
    headSha: string,
  ): Promise<DiffRefs | null> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const mr = await api<MergeRequestPayload & { diff_refs?: DiffRefs | null }>(
        "startThread",
        project,
        "GET",
        mrRoute(project, iid),
      );
      if (mr.diff_refs?.head_sha === headSha) return mr.diff_refs;
      await sleep(1_500);
    }
    return null;
  }

  const threads: PullRequestThreads = {
    list: (slug, prNumber) => listThreads(gitlab, slug, prNumber, 20),

    async start(slug, prNumber, input): Promise<PostedNote & { positioned: boolean }> {
      requireWrite("startThread");
      const project = projectPath(slug, instance);
      const route = `${mrRoute(project, prNumber)}/discussions`;
      const posted = (discussion: DiscussionPayload, positioned: boolean) => {
        const noteId = discussion.notes[0]?.id ?? 0;
        return {
          threadId: discussion.id,
          noteId,
          url: noteUrl(project, prNumber, noteId),
          positioned,
        };
      };
      const position = input.position;
      if (position) {
        const refs = await diffRefsAt(project, prNumber, position.headSha);
        if (refs) {
          try {
            const discussion = await api<DiscussionPayload>("startThread", project, "POST", route, {
              body: input.body,
              position: {
                position_type: "text",
                base_sha: refs.base_sha,
                start_sha: refs.start_sha,
                head_sha: refs.head_sha,
                old_path: position.path,
                new_path: position.path,
                new_line: position.line,
              },
            });
            return posted(discussion, true);
          } catch (error) {
            // A line GitLab cannot place (outside the diff, an unchanged line that
            // needs its old number too) is refused with a 400: the comment goes on
            // the merge request instead, naming the line.
            if (!(error instanceof ScmError) || error.status !== 400) throw error;
          }
        }
      }
      const body = position
        ? `On \`${position.path}:${position.line}\`:\n\n${input.body}`
        : input.body;
      const discussion = await api<DiscussionPayload>("startThread", project, "POST", route, {
        body,
      });
      return posted(discussion, false);
    },

    async reply(slug, prNumber, threadId, body): Promise<PostedNote> {
      requireWrite("replyToThread");
      const project = projectPath(slug, instance);
      const note = await api<NotePayload>(
        "replyToThread",
        project,
        "POST",
        `${mrRoute(project, prNumber)}/discussions/${encodeURIComponent(threadId)}/notes`,
        { body },
      );
      return { threadId, noteId: note.id, url: noteUrl(project, prNumber, note.id) };
    },

    async resolve(slug, prNumber, threadId): Promise<void> {
      requireWrite("resolveThread");
      const project = projectPath(slug, instance);
      await api<unknown>(
        "resolveThread",
        project,
        "PUT",
        `${mrRoute(project, prNumber)}/discussions/${encodeURIComponent(threadId)}`,
        { resolved: true },
      );
    },
  };

  return {
    id: "gitlab",
    canWrite,
    opensPullRequests: true,
    publication(slug) {
      const project = remote(slug);
      if (
        !/^[\w.-]+(?:\/[\w.-]+)+$/.test(project) ||
        project.split("/").some((p) => p === "." || p === "..") ||
        gitUrlTemplate !== instance + "/{slug}.git"
      )
        throw Error("Unsupported publication transport");
      const adapter = transport.publication!(project);
      return {
        ...adapter,
        async identity() {
          const user = await gitlab.request<{ username: string }>("account", "GET", "/user");
          const repo = await api<{
            path_with_namespace: string;
            archived: boolean;
            permissions?: {
              project_access?: { access_level: number };
              group_access?: { access_level: number };
            };
          }>("access", project, "GET", projectRoute(project));
          if (
            !user.username ||
            repo.archived ||
            repo.path_with_namespace.toLowerCase() !== project.toLowerCase() ||
            Math.max(
              repo.permissions?.project_access?.access_level ?? 0,
              repo.permissions?.group_access?.access_level ?? 0,
            ) < 30
          )
            throw Error("Access unavailable");
          const { identity } = await adapter.identity();
          return {
            account: user.username,
            repository: new URL(instance).href.replace(/\/$/, "") + "/" + project.toLowerCase(),
            identity,
          };
        },
        async requests(branch) {
          const query = new URLSearchParams({
            state: "all",
            scope: "all",
            source_branch: branch,
            per_page: "100",
          });
          const rows = await api<MergeRequestPayload[]>(
            "inspect",
            project,
            "GET",
            projectRoute(project) + "/merge_requests?" + query.toString(),
          );
          if (rows.length >= 100) throw Error("Incomplete request list");
          return rows.map((r) => ({ ...toPullRequestInfo(r), body: r.description ?? "" }));
        },
        async create(action) {
          requireWrite("publication");
          try {
            await api("publication", project, "POST", projectRoute(project) + "/merge_requests", {
              source_branch: action.branch,
              target_branch: action.target,
              title: action.request!.title,
              description: action.request!.body,
            });
            return "sent";
          } catch (e) {
            if (e instanceof ScmError && [400, 403, 422].includes(e.status ?? 0)) return "rejected";
            throw e;
          }
        },
      };
    },
    threads,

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
