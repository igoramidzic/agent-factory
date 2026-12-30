/**
 * Source control on GitLab (gitlab.com or a self-managed instance), with one access token.
 *
 * Commits are read and pushed by the plain git adapter (packages/scm-git), so a sandbox never
 * holds a credential. Over HTTPS the token authenticates git as well; with an SSH URL template
 * git uses this machine's own key to read, and nothing can be published. Merge requests go
 * through GitLab's REST API, version 4.
 *
 * The port speaks of pull requests; here each one is a merge request, and its number is the merge
 * request's `iid` (the `!12` people see).
 */

import { gitlabProjectPathSchema, type PullRequestInfo, type ScmProvider } from "@af/core";
import { createGitScm } from "@af/scm-git";
import { accessLevel, createGitLabApi, type Permissions, ScmError } from "./api";

export interface GitLabScmOptions {
  /** The instance: `https://gitlab.com`, or a self-managed one, with its path if it has one. */
  url: string;
  /** A personal, project or group access token with the `api` scope. */
  token: string;
  /** read-only: `canWrite` is false and no request can be opened. */
  mode: "read-write" | "read-only";
  /** Where commits are fetched and built, each in a folder that is deleted afterwards. */
  dataDir: string;
  /**
   * How a project path becomes a git remote. Default: `<url>/{slug}.git`, over HTTPS with the
   * token. `git@gitlab.example.com:{slug}.git` fetches with this machine's SSH key instead.
   * Nothing can be published then.
   */
  gitUrlTemplate?: string | undefined;
  /** Who the pushed commits are by. Default: this machine's git identity. */
  author?: { name?: string | undefined; email?: string | undefined };
  /** The git binary. */
  git?: string;
  fetch?: typeof fetch;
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
}

/** `locked`, a merge request in the middle of being merged, is no longer open. */
export const requestState = (state: string) =>
  state === "opened" ? "open" : state === "merged" ? "merged" : "closed";

function toPullRequestInfo(mr: MergeRequestPayload): PullRequestInfo {
  return {
    number: mr.iid,
    url: mr.web_url,
    title: mr.title,
    state: requestState(mr.state),
    draft: mr.draft ?? mr.work_in_progress ?? false,
    headBranch: mr.source_branch,
    headSha: mr.sha ?? "",
    baseBranch: mr.target_branch,
    sameRepo:
      typeof mr.source_project_id === "number" && mr.source_project_id === mr.target_project_id,
    authorLogin: mr.author?.username ?? null,
  };
}

const projectRoute = (project: string): string => `/projects/${encodeURIComponent(project)}`;
/** How publications name a repository. Work on the same one is told apart by it. */
export const gitlabIdentity = (slug: string, instance: string) =>
  new URL(instance).href.replace(/\/$/, "") + "/" + projectPath(slug, instance).toLowerCase();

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

/** The same path, only when it is fit to go into a request with someone's token. */
export const checkedPath = (slug: string, instanceUrl: string) =>
  gitlabProjectPathSchema.parse(projectPath(slug, instanceUrl));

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

  return {
    id: "gitlab",
    canWrite,
    publication(slug) {
      const project = remote(slug);
      if (
        !/^[\w.-]+(?:\/[\w.-]+)+$/.test(project) ||
        project.split("/").some((p) => p === "." || p === "..") ||
        gitUrlTemplate !== instance + "/{slug}.git"
      )
        throw Error("Unsupported publication transport");
      const adapter = transport.publication(project);
      return {
        ...adapter,
        async identity() {
          const user = await gitlab.request<{ username: string }>("account", "GET", "/user");
          const repo = await api<{
            path_with_namespace: string;
            archived: boolean;
            permissions?: Permissions;
          }>("access", project, "GET", projectRoute(project));
          if (
            !user.username ||
            repo.archived ||
            repo.path_with_namespace.toLowerCase() !== project.toLowerCase() ||
            accessLevel(repo.permissions) < 30
          )
            throw Error("Access unavailable");
          const { identity } = await adapter.identity();
          return {
            account: user.username,
            repository: gitlabIdentity(project, instance),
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
          if (!canWrite) throw new ScmError("GitLab is read-only.");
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
    snapshot: (slug, sha, signal) => transport.snapshot(remote(slug), sha, signal),
  };
}
