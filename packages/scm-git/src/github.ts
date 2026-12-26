import { execFile } from "node:child_process";
import {
  REQUEST_PAGE_SIZE,
  type PullRequestInfo,
  REQUEST_TEXT_LIMIT,
  RepositoryError,
  type RepositoryRequest,
  type RepositoryRequestDetail,
  type RepositoryRequests,
  type RequestStatus,
  type RequestsFilter,
  type ScmProvider,
} from "@af/core";
import { createGitScm, type GitScmOptions } from "./git";
import { hostUnreachable, retryRead } from "./retry";

export function githubProject(slug: string): string {
  const path = slug.replace(/^https:\/\/github\.com\//i, "").replace(/\.git$/, "");
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(path) || /\/\.{1,2}$/.test(path))
    throw new Error("Expected a GitHub owner/repo or HTTPS clone URL.");
  return path;
}

/** How publications name a repository. Work on the same one is told apart by it. */
export const githubIdentity = (slug: string) => "github.com/" + githubProject(slug).toLowerCase();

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

export class GitHubError extends Error {
  constructor(readonly status?: number) {
    super(
      status
        ? `GitHub API returned HTTP ${status}.`
        : "GitHub CLI failed. Check gh auth status on the worker.",
    );
  }
}

class UnknownFlag extends Error {}

function request(
  path: string,
  method: string,
  body?: unknown,
  paginate = false,
  signal?: AbortSignal,
): Promise<unknown> {
  const call = () => send(path, method, body, paginate, signal);
  // A write may have arrived even when its answer did not.
  return method === "GET" && !paginate ? retryRead(call, signal) : call();
}

// Keep PR bodies off the command line and credentials in the host's gh session.
function send(
  path: string,
  method: string,
  body?: unknown,
  paginate = false,
  signal?: AbortSignal,
  /** For an answer that is not JSON, with whatever flags its text needs. */
  text?: string[],
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const args = ["api", "--hostname", "github.com", "--method", method, path];
    if (paginate) args.push("--paginate", "--slurp");
    if (body !== undefined) args.push("--input", "-");
    if (text) args.push(...text);
    const child = execFile(
      "gh",
      args,
      { signal, timeout: signal ? 15000 : 60000, maxBuffer: (signal ? 4 : 16) * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          if (/^unknown flag/.test(stderr)) return reject(new UnknownFlag());
          const status = Number(/HTTP (\d{3})/.exec(stderr)?.[1]) || undefined;
          // Node also kills a CLI whose output is too long, and gives that a code.
          const expired = error.killed && !error.code;
          const silent = status
            ? [502, 503, 504].includes(status)
            : expired || hostUnreachable(stderr);
          return reject(
            silent && !signal?.aborted
              ? new RepositoryError("unreachable")
              : new GitHubError(status),
          );
        }
        if (text) return resolve(stdout);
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
/** A log. The CLI refuses its colors unless told otherwise, and older versions have no such flag. */
export async function githubText(path: string, signal: AbortSignal): Promise<string> {
  const read = (flags: string[]) =>
    send(path, "GET", undefined, false, signal, flags) as Promise<string>;
  try {
    return await read(["--allow-escape-sequences"]);
  } catch (error) {
    if (!(error instanceof UnknownFlag)) throw error;
    return read([]);
  }
}
export const githubPost = (path: string, body: unknown, signal: AbortSignal) =>
  request(path, "POST", body, false, signal);
/** A read, though it travels as a POST. */
export const githubQuery = (query: string, variables: object, signal: AbortSignal) =>
  githubPost("graphql", { query, variables }, signal);

const REQUESTS = `query($owner: String!, $name: String!, $states: [PullRequestState!], $after: String, $branch: String) {
  repository(owner: $owner, name: $name) {
    url
    open: pullRequests(states: OPEN, headRefName: $branch) { totalCount }
    merged: pullRequests(states: MERGED, headRefName: $branch) { totalCount }
    closed: pullRequests(states: CLOSED, headRefName: $branch) { totalCount }
    all: pullRequests(headRefName: $branch) { totalCount }
    pullRequests(states: $states, headRefName: $branch, first: ${REQUEST_PAGE_SIZE}, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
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
interface PullNode {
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
        nodes: PullNode[];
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
  { state, cursor, branch }: RequestsFilter,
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
        branch: branch ?? null,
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
    items: page.nodes.map(row),
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  };
}

function row(pr: PullNode): RepositoryRequest {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: stateOf(pr.state),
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
    checks: checksOf(pr.commits),
  };
}

interface StatusNode extends Pick<PullNode, "number" | "title" | "url" | "isDraft" | "state"> {
  additions: number;
  deletions: number;
  commits: {
    nodes: {
      commit: {
        statusCheckRollup: {
          state: string;
          contexts?: {
            checkRunCountsByState: StateCount[] | null;
            statusContextCountsByState: StateCount[] | null;
          };
        } | null;
      };
    }[];
  };
}
interface StateCount {
  state: string;
  count: number;
}

const stateOf = (state: PullNode["state"]) =>
  state === "MERGED" ? "merged" : state === "OPEN" ? "open" : "closed";
const checksOf = (commits: PullNode["commits"]) =>
  CHECKS[commits.nodes.at(-1)?.commit.statusCheckRollup?.state as keyof typeof CHECKS] ?? null;

function checkCountsOf(commits: StatusNode["commits"]): Pick<RequestStatus, "checkCounts"> {
  const contexts = commits.nodes.at(-1)?.commit.statusCheckRollup?.contexts;
  if (!contexts) return {};
  const counted = [
    ...(contexts.checkRunCountsByState ?? []),
    ...(contexts.statusContextCountsByState ?? []),
  ].filter(({ state }) => CONCLUSIONS[state] !== "skipped");
  const sum = (counts: StateCount[]) => counts.reduce((all, { count }) => all + count, 0);
  const total = sum(counted);
  if (!total) return {};
  const passed = sum(counted.filter(({ state }) => CONCLUSIONS[state] === "passed"));
  return { checkCounts: { passed, total } };
}

/** What became of some of a repository's pull requests, in one query. */
export async function githubRequestStatuses(
  slug: string,
  numbers: number[],
  signal: AbortSignal,
): Promise<RequestStatus[]> {
  const [owner, name] = githubProject(slug).split("/");
  const asked = numbers.map(
    (number, index) =>
      `r${index}: pullRequest(number: ${Math.trunc(number)}) { number title url isDraft state additions deletions commits(last: 1) { nodes { commit { statusCheckRollup { state contexts { checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } } }`,
  );
  const reply = (await githubQuery(
    `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${asked.join(" ")} } }`,
    { owner, name },
    signal,
  )) as { data?: { repository: Record<string, StatusNode | null> | null } };
  if (!reply.data?.repository) throw new Error("GitHub did not show the pull requests.");
  return Object.values(reply.data.repository).flatMap((pr) =>
    pr
      ? [
          {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            state: stateOf(pr.state),
            draft: pr.isDraft,
            checks: checksOf(pr.commits),
            ...checkCountsOf(pr.commits),
            additions: pr.additions,
            deletions: pr.deletions,
          },
        ]
      : [],
  );
}

const REQUEST = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title url isDraft state createdAt updatedAt headRefName baseRefName
      author { login }
      labels(first: 8) { nodes { name color } }
      totalCommentsCount reviewDecision
      body additions deletions changedFiles
      latestReviews(first: 20) { nodes { state author { login } } }
      comments(last: 20) { nodes { body createdAt author { login } } }
      commits(last: 20) {
        nodes {
          commit {
            oid messageHeadline committedDate
            author { name user { login } }
            statusCheckRollup {
              state
              contexts(first: 30) {
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

interface Context {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
}
interface PullDetail extends PullNode {
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  latestReviews: { nodes: { state: string; author: { login: string } | null }[] } | null;
  comments: { nodes: { body: string; createdAt: string; author: { login: string } | null }[] };
  commits: {
    nodes: {
      commit: {
        oid: string;
        messageHeadline: string;
        committedDate: string;
        author: { name: string | null; user: { login: string } | null } | null;
        statusCheckRollup: { state: string; contexts: { nodes: Context[] } } | null;
      };
    }[];
  };
}

export const CONCLUSIONS: Record<string, RepositoryRequestDetail["runs"][number]["status"]> = {
  SUCCESS: "passed",
  NEUTRAL: "passed",
  FAILURE: "failed",
  ERROR: "failed",
  TIMED_OUT: "failed",
  STARTUP_FAILURE: "failed",
  CANCELLED: "canceled",
  SKIPPED: "skipped",
  ACTION_REQUIRED: "manual",
  PENDING: "running",
  EXPECTED: "pending",
};
const web = (url?: string | null) => (url && /^https?:\/\//.test(url) ? { url } : {});

/** One pull request with its description, check runs, commits and comments. */
export async function readGitHubRequest(
  slug: string,
  number: number,
  signal: AbortSignal,
): Promise<RepositoryRequestDetail> {
  const [owner, name] = githubProject(slug).split("/");
  const reply = (await request(
    "graphql",
    "POST",
    { query: REQUEST, variables: { owner, name, number } },
    false,
    signal,
  )) as { data?: { repository: { pullRequest: PullDetail | null } | null } };
  const pr = reply.data?.repository?.pullRequest;
  if (!pr) throw new Error("GitHub did not show the pull request.");
  const head = pr.commits.nodes.at(-1)?.commit;
  return {
    ...row(pr),
    provider: "github",
    description: pr.body.slice(0, REQUEST_TEXT_LIMIT),
    additions: pr.additions,
    deletions: pr.deletions,
    files: pr.changedFiles,
    approvedBy: (pr.latestReviews?.nodes ?? []).flatMap((review) =>
      review.state === "APPROVED" && review.author ? [review.author.login] : [],
    ),
    runs: (head?.statusCheckRollup?.contexts.nodes ?? []).map((run) =>
      run.__typename === "CheckRun"
        ? {
            name: run.name ?? "",
            status: run.conclusion
              ? (CONCLUSIONS[run.conclusion] ?? "failed")
              : run.status === "IN_PROGRESS"
                ? "running"
                : "pending",
            ...web(run.detailsUrl),
          }
        : {
            name: run.context ?? "",
            status: CONCLUSIONS[run.state ?? ""] ?? "pending",
            ...web(run.targetUrl),
          },
    ),
    commits: pr.commits.nodes.map(({ commit }) => ({
      sha: commit.oid,
      title: commit.messageHeadline,
      author: commit.author?.user?.login ?? commit.author?.name ?? null,
      at: commit.committedDate,
    })),
    notes: pr.comments.nodes.map((note) => ({
      author: note.author?.login ?? null,
      body: note.body.slice(0, REQUEST_TEXT_LIMIT),
      at: note.createdAt,
    })),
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
            repository: githubIdentity(repo.slug),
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
              draft: false,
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
