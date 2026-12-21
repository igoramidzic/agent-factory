import { execFile } from "node:child_process";
import {
  REQUEST_PAGE_SIZE,
  type PullRequestInfo,
  type RepositoryRequests,
  type RepositoryRequestsQuery,
  type ScmProvider,
} from "@af/core";
import { createGitScm, type GitScmOptions } from "./git";

export function githubProject(slug: string): string {
  const path = slug.replace(/^https:\/\/github\.com\//i, "").replace(/\.git$/, "");
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(path) || /\/\.{1,2}$/.test(path))
    throw new Error("Expected a GitHub owner/repo or HTTPS clone URL.");
  return path;
}

interface Pull {
  body?: string;
  number: number;
  html_url: string;
  title: string;
  state: string;
  draft?: boolean;
  merged_at?: string | null;
  head: { ref: string; sha: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number } };
  user: { login: string } | null;
}

function info(pr: Pull): PullRequestInfo {
  return {
    number: pr.number,
    url: pr.html_url,
    title: pr.title,
    state: pr.merged_at ? "merged" : pr.state === "open" ? "open" : "closed",
    draft: pr.draft ?? false,
    headBranch: pr.head.ref,
    headSha: pr.head.sha,
    baseBranch: pr.base.ref,
    sameRepo: pr.head.repo?.id === pr.base.repo.id,
    authorLogin: pr.user?.login ?? null,
  };
}

class GitHubError extends Error {
  constructor(readonly status?: number) {
    super(
      status
        ? `GitHub API returned HTTP ${status}.`
        : "GitHub CLI failed. Check gh auth status on the worker.",
    );
  }
}

// Keep PR bodies off the command line and credentials in the host's gh session.
function request(
  path: string,
  method: string,
  body?: unknown,
  paginate = false,
  signal?: AbortSignal,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const args = ["api", "--hostname", "github.com", "--method", method, path];
    if (paginate) args.push("--paginate", "--slurp");
    if (body !== undefined) args.push("--input", "-");
    const child = execFile(
      "gh",
      args,
      { signal, timeout: signal ? 15000 : 60000, maxBuffer: (signal ? 4 : 16) * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error)
          return reject(new GitHubError(Number(/HTTP (\d{3})/.exec(stderr)?.[1]) || undefined));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("GitHub CLI returned invalid JSON."));
        }
      },
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify(body));
  });
}

export const githubRead = (path: string, signal: AbortSignal) =>
  request(path, "GET", undefined, false, signal);

const REQUESTS = `query($owner: String!, $name: String!, $states: [PullRequestState!], $after: String) {
  repository(owner: $owner, name: $name) {
    url
    open: pullRequests(states: OPEN) { totalCount }
    merged: pullRequests(states: MERGED) { totalCount }
    closed: pullRequests(states: CLOSED) { totalCount }
    all: pullRequests { totalCount }
    pullRequests(states: $states, first: ${REQUEST_PAGE_SIZE}, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url isDraft state createdAt updatedAt headRefName baseRefName
        author { login }
        labels(first: 8) { nodes { name color } }
        totalCommentsCount reviewDecision
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

interface Counted {
  totalCount: number;
}
interface RequestsReply {
  data?: {
    repository: {
      url: string;
      open: Counted;
      merged: Counted;
      closed: Counted;
      all: Counted;
      pullRequests: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: {
          number: number;
          title: string;
          url: string;
          isDraft: boolean;
          state: "OPEN" | "CLOSED" | "MERGED";
          createdAt: string;
          updatedAt: string;
          headRefName: string;
          baseRefName: string;
          author: { login: string } | null;
          labels: { nodes: { name: string; color: string }[] } | null;
          totalCommentsCount: number | null;
          reviewDecision: string | null;
          commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
        }[];
      };
    } | null;
  };
}

const CHECKS = {
  SUCCESS: "passed",
  FAILURE: "failed",
  ERROR: "failed",
  PENDING: "running",
  EXPECTED: "pending",
} as const;

/**
 * A repository's pull requests with the count behind each state, in one query through
 * the authenticated CLI. GraphQL travels as a POST. The document is a query and changes nothing.
 */
export async function listGitHubRequests(
  slug: string,
  { state, cursor }: RepositoryRequestsQuery,
  signal: AbortSignal,
): Promise<RepositoryRequests> {
  const [owner, name] = githubProject(slug).split("/");
  const reply = (await request(
    "graphql",
    "POST",
    {
      query: REQUESTS,
      variables: {
        owner,
        name,
        states: state === "all" ? null : [state.toUpperCase()],
        after: cursor ?? null,
      },
    },
    false,
    signal,
  )) as RequestsReply;
  const repo = reply.data?.repository;
  if (!repo) throw new Error("GitHub did not list the pull requests.");
  const page = repo.pullRequests;
  return {
    provider: "github",
    url: repo.url + "/pulls",
    counts: {
      open: repo.open.totalCount,
      merged: repo.merged.totalCount,
      closed: repo.closed.totalCount,
      all: repo.all.totalCount,
    },
    items: page.nodes.map((pr) => ({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      state: pr.state === "MERGED" ? "merged" : pr.state === "OPEN" ? "open" : "closed",
      draft: pr.isDraft,
      author: pr.author?.login ?? null,
      sourceBranch: pr.headRefName,
      targetBranch: pr.baseRefName,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      labels: (pr.labels?.nodes ?? []).map((label) => ({
        name: label.name,
        ...(/^[0-9a-f]{6}$/i.test(label.color) && { color: "#" + label.color }),
      })),
      comments: pr.totalCommentsCount ?? 0,
      approved: pr.reviewDecision === "APPROVED",
      checks:
        CHECKS[pr.commits.nodes[0]?.commit.statusCheckRollup?.state as keyof typeof CHECKS] ?? null,
    })),
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  };
}

export function createGitHubScm(
  options: Pick<GitScmOptions, "dataDir" | "mode" | "author">,
): ScmProvider {
  const git = createGitScm({
    ...options,
    id: "github",
    urlTemplate: "https://github.com/{slug}.git",
    env: {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_1: "!gh auth git-credential",
    },
  });
  async function api<T>(slug: string, path: string, method = "GET", body?: unknown): Promise<T> {
    if (method !== "GET" && !git.canWrite) throw new Error("GitHub is read-only.");
    return (await request(`repos/${githubProject(slug)}/${path}`, method, body)) as T;
  }
  return {
    ...git,
    opensPullRequests: true,
    publication(slug) {
      const project = githubProject(slug);
      return {
        ...git.publication!(project),
        async identity() {
          const account = (await request("user", "GET")) as { login: string };
          const repo = await githubDirectory.get(project);
          if (
            !repo.canPush ||
            repo.archived ||
            !account.login ||
            repo.slug.toLowerCase() !== project.toLowerCase()
          )
            throw Error("Access unavailable");
          const { identity } = await git.publication!(project).identity();
          return {
            account: account.login,
            repository: "github.com/" + repo.slug.toLowerCase(),
            identity,
          };
        },
        async requests(branch) {
          const query = new URLSearchParams({
            state: "all",
            head: project.split("/")[0] + ":" + branch,
            per_page: "100",
          });
          const rows = await api<Pull[]>(project, "pulls?" + query.toString());
          if (rows.length >= 100) throw Error("Incomplete request list");
          return rows.map((r) => ({ ...info(r), body: r.body ?? "" }));
        },
        async create(action) {
          try {
            await api(project, "pulls", "POST", {
              head: action.branch,
              base: action.target,
              title: action.request!.title,
              body: action.request!.body,
              draft: true,
            });
            return "sent";
          } catch (e) {
            if (e instanceof GitHubError && [400, 403, 422].includes(e.status ?? 0))
              return "rejected";
            throw e;
          }
        },
      };
    },
    getRepo: (slug) => git.getRepo(githubProject(slug)),
    getBranchHead: (slug, branch) => git.getBranchHead(githubProject(slug), branch),
    getCloneAccess: (slug) => git.getCloneAccess(githubProject(slug)),
    publishBranch: (slug, input) => git.publishBranch(githubProject(slug), input),
    async openPullRequest(slug, input) {
      if (!git.canWrite) throw new Error("GitHub is read-only.");
      const owner = githubProject(slug).split("/")[0];
      const query = new URLSearchParams({
        state: "open",
        head: owner + ":" + input.head,
        base: input.base,
      });
      const existing = async () =>
        (await api<Pull[]>(slug, "pulls?" + query.toString())).find((pr) => info(pr).sameRepo);
      let pr = await existing();
      if (!pr) {
        try {
          pr = await api<Pull>(slug, "pulls", "POST", input);
        } catch (error) {
          if (!(error instanceof GitHubError && error.status === 422)) throw error;
          pr = await existing();
          if (!pr) throw error;
        }
      }
      return { number: pr.number, url: pr.html_url, authorLogin: pr.user?.login ?? null };
    },
    async getPullRequest(slug, number) {
      try {
        return info(await api<Pull>(slug, "pulls/" + number));
      } catch (error) {
        if (error instanceof GitHubError && error.status === 404) return null;
        throw error;
      }
    },
    async listOpenPullRequests(slug, limit) {
      const pulls = await api<Pull[]>(
        slug,
        "pulls?state=open&sort=updated&direction=desc&per_page=" + Math.min(limit, 100),
      );
      return pulls.slice(0, limit).map(info);
    },
    async updatePullRequest(slug, number, patch) {
      await api(slug, "pulls/" + number, "PATCH", patch);
    },
    async commentOnPullRequest(slug, number, body) {
      await api(slug, `issues/${number}/comments`, "POST", { body });
    },
    async requestReviewers(slug, number, logins) {
      const requested: string[] = [];
      const skipped: { login: string; reason: string }[] = [];
      for (const login of logins) {
        try {
          await api(slug, `pulls/${number}/requested_reviewers`, "POST", { reviewers: [login] });
          requested.push(login);
        } catch (error) {
          if (!(error instanceof GitHubError && error.status === 422)) throw error;
          skipped.push({ login, reason: "GitHub declined this reviewer." });
        }
      }
      return { requested, skipped };
    },
  };
}

interface Repository {
  full_name: string;
  description: string | null;
  archived: boolean;
  default_branch: string | null;
  permissions?: { push: boolean };
}

function describeRepo(repo: Repository) {
  return {
    slug: repo.full_name,
    description: repo.description ?? "",
    archived: repo.archived,
    defaultBranch: repo.default_branch ?? "",
    canPush: repo.permissions?.push === true,
  };
}

export const githubDirectory = {
  async status() {
    const account = (await request("user", "GET")) as { login: string };
    const pages = (await request(
      "user/repos?per_page=100&sort=pushed&direction=desc",
      "GET",
      undefined,
      true,
    )) as Repository[][];
    return { login: account.login, projects: pages.flat().map(describeRepo) };
  },
  async get(slug: string) {
    return describeRepo((await request("repos/" + githubProject(slug), "GET")) as Repository);
  },
};
