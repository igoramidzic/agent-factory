import {
  gitlabProjectPathSchema,
  REQUEST_PAGE_SIZE,
  REQUEST_TEXT_LIMIT,
  type RepositoryRequest,
  type RepositoryRequestDetail,
  type RepositoryRequests,
  type RequestStatus,
  type RequestsFilter,
} from "@af/core";
import { createGitLabApi, ScmError, type GitLabApiOptions } from "./api";
import { projectPath } from "./gitlab";

const ROW = `iid title webUrl draft state createdAt updatedAt sourceBranch targetBranch
      author { username }
      labels(first: 8) { nodes { title color } }
      userNotesCount approved`;

const REQUESTS = `query($path: ID!, $state: MergeRequestState, $after: String, $branches: [String!]) {
  project(fullPath: $path) {
    webUrl
    open: mergeRequests(state: opened, sourceBranches: $branches) { count }
    merged: mergeRequests(state: merged, sourceBranches: $branches) { count }
    closed: mergeRequests(state: closed, sourceBranches: $branches) { count }
    all: mergeRequests(sourceBranches: $branches) { count }
    mergeRequests(state: $state, sourceBranches: $branches, first: ${REQUEST_PAGE_SIZE}, after: $after, sort: UPDATED_DESC) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${ROW}
        headPipeline { status }
      }
    }
  }
}`;

interface Counted {
  count: number;
}
interface MergeNode {
  iid: string;
  title: string;
  webUrl: string;
  draft: boolean;
  state: string;
  createdAt: string;
  updatedAt: string;
  sourceBranch: string;
  targetBranch: string;
  author: { username: string } | null;
  labels: { nodes: { title: string; color: string }[] } | null;
  userNotesCount: number | null;
  approved: boolean | null;
  headPipeline: { status: string } | null;
}
interface Reply {
  data?: {
    project: {
      webUrl: string;
      open: Counted;
      merged: Counted;
      closed: Counted;
      all: Counted;
      mergeRequests: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: MergeNode[];
      };
    } | null;
  };
}

const CHECKS: Record<string, RepositoryRequests["items"][number]["checks"]> = {
  SUCCESS: "passed",
  FAILED: "failed",
  RUNNING: "running",
  CANCELING: "running",
  CANCELED: "canceled",
  SKIPPED: "skipped",
  MANUAL: "manual",
};

/** Every call stops with the caller and never follows a redirect with the token. */
export function reader(options: GitLabApiOptions, signal: AbortSignal) {
  const transport = options.fetch ?? fetch;
  const { attempt } = options;
  return createGitLabApi({
    ...options,
    ...(attempt && { attempt: (send, call) => attempt(send, { ...call, signal }) }),
    fetch: (url, init) =>
      transport(url, {
        ...init,
        redirect: "error",
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      }),
  });
}

const stateOf = (state: string) =>
  state === "merged" ? "merged" : state === "closed" ? "closed" : "open";
const checksOf = (pipeline: MergeNode["headPipeline"]) =>
  pipeline ? (CHECKS[pipeline.status] ?? "pending") : null;

function row(mr: MergeNode): RepositoryRequest {
  return {
    number: Number(mr.iid),
    title: mr.title,
    url: mr.webUrl,
    state: stateOf(mr.state),
    draft: mr.draft,
    author: mr.author?.username ?? null,
    sourceBranch: mr.sourceBranch,
    targetBranch: mr.targetBranch,
    createdAt: mr.createdAt,
    updatedAt: mr.updatedAt,
    labels: (mr.labels?.nodes ?? []).map((label) => ({
      name: label.title,
      ...(/^#[0-9a-f]{6}$/i.test(label.color) && { color: label.color }),
    })),
    comments: mr.userNotesCount ?? 0,
    approved: mr.approved === true,
    checks: checksOf(mr.headPipeline),
  };
}

const stateFilter = (state: RequestsFilter["state"]) =>
  state === "all" ? null : state === "open" ? "opened" : state;

/**
 * A project's merge requests with the count behind each state, in one GraphQL query.
 * The token decides what is visible: pass the caller's own where people sign in with GitLab.
 */
export async function listGitLabRequests(
  options: GitLabApiOptions,
  slug: string,
  { state, cursor, branch }: RequestsFilter,
  signal: AbortSignal,
): Promise<RepositoryRequests> {
  const gitlab = reader(options, signal);
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const reply = await gitlab.request<Reply>("could not list merge requests", "POST", "/graphql", {
    query: REQUESTS,
    variables: {
      path,
      state: stateFilter(state),
      after: cursor ?? null,
      branches: branch ? [branch] : null,
    },
  });
  const project = reply.data?.project;
  // GraphQL answers 200 with a null project for one the token cannot see.
  if (!project) throw new ScmError("GitLab could not list merge requests.", 404);
  const page = project.mergeRequests;
  return {
    provider: "gitlab",
    url: project.webUrl + "/-/merge_requests",
    counts: {
      open: project.open.count,
      merged: project.merged.count,
      closed: project.closed.count,
      all: project.all.count,
    },
    items: page.nodes.map(row),
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  };
}

const MINE = {
  author: "authoredMergeRequests",
  reviewer: "reviewRequestedMergeRequests",
  assignee: "assignedMergeRequests",
} as const;

/** The merge requests that the token's own account has a part in, in one project or in all. */
export async function listMyGitLabRequests(
  options: GitLabApiOptions,
  {
    role,
    project,
    state,
    cursor,
  }: Pick<RequestsFilter, "state" | "cursor"> & {
    role: keyof typeof MINE;
    project?: string | undefined;
  },
  signal: AbortSignal,
): Promise<{
  count: number;
  items: (RepositoryRequest & { project: string })[];
  next: string | null;
}> {
  interface Page extends Counted {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: (MergeNode & { project: { fullPath: string } })[];
  }
  const reply = await reader(options, signal).request<{
    data?: { currentUser: { mergeRequests: Page | null } | null } | null;
  }>("could not list merge requests", "POST", "/graphql", {
    query: `query($path: String, $state: MergeRequestState, $after: String) {
  currentUser {
    mergeRequests: ${MINE[role]}(projectPath: $path, state: $state, first: ${REQUEST_PAGE_SIZE}, after: $after, sort: UPDATED_DESC) {
      count
      pageInfo { hasNextPage endCursor }
      nodes {
        project { fullPath }
        ${ROW}
        headPipeline { status }
      }
    }
  }
}`,
    variables: { path: project ?? null, state: stateFilter(state), after: cursor ?? null },
  });
  const page = reply.data?.currentUser?.mergeRequests;
  if (!page) throw new ScmError("GitLab could not list merge requests.");
  return {
    count: page.count,
    items: page.nodes.map((mr) => ({ ...row(mr), project: mr.project.fullPath })),
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  };
}

const statuses = (jobs: string) => `query($path: ID!, $iids: [String!], $first: Int!) {
  project(fullPath: $path) {
    mergeRequests(iids: $iids, first: $first) {
      nodes {
        iid title webUrl draft state
        headPipeline { status ${jobs} }
        diffStatsSummary { additions deletions }
      }
    }
  }
}`;

const STATUSES = statuses(`all: jobs(retried: false) { count }
        passed: jobs(retried: false, statuses: [SUCCESS]) { count }
        idle: jobs(retried: false, statuses: [SKIPPED, MANUAL]) { count }`);
/** For an instance too old to count a pipeline's jobs. */
const STATUSES_CORE = statuses("");

interface CountedPipeline {
  status: string;
  all?: Counted | null;
  passed?: Counted | null;
  idle?: Counted | null;
}
function checkCountsOf(pipeline: CountedPipeline | null): Pick<RequestStatus, "checkCounts"> {
  if (!pipeline?.all || !pipeline.passed || !pipeline.idle) return {};
  const total = pipeline.all.count - pipeline.idle.count;
  return total > 0 ? { checkCounts: { passed: pipeline.passed.count, total } } : {};
}

/** What became of some of a project's merge requests, in one query. At most 100 at a time. */
export async function gitlabRequestStatuses(
  options: GitLabApiOptions,
  slug: string,
  numbers: number[],
  signal: AbortSignal,
): Promise<RequestStatus[]> {
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const gitlab = reader(options, signal);
  type Reply = {
    data?: {
      project: {
        mergeRequests: {
          nodes: (Pick<MergeNode, "iid" | "title" | "webUrl" | "draft" | "state"> & {
            headPipeline: CountedPipeline | null;
            diffStatsSummary: { additions: number; deletions: number } | null;
          })[];
        };
      } | null;
    } | null;
  };
  const ask = (query: string) =>
    gitlab.request<Reply>("could not read merge requests", "POST", "/graphql", {
      query,
      variables: { path, iids: numbers.map(String), first: numbers.length },
    });
  let reply = await ask(STATUSES);
  // A field this instance does not know fails the whole query: ask for less.
  if (!reply.data) reply = await ask(STATUSES_CORE);
  const project = reply.data?.project;
  if (!project) throw new ScmError("GitLab could not read merge requests.", 404);
  return project.mergeRequests.nodes.map((mr) => ({
    number: Number(mr.iid),
    title: mr.title,
    url: mr.webUrl,
    state: stateOf(mr.state),
    draft: mr.draft,
    checks: checksOf(mr.headPipeline),
    ...checkCountsOf(mr.headPipeline),
    additions: mr.diffStatsSummary?.additions ?? null,
    deletions: mr.diffStatsSummary?.deletions ?? null,
  }));
}

const detail = (extra: string, pipeline: string) => `query($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    mergeRequest(iid: $iid) {
      ${ROW}
      headPipeline { status ${pipeline} }
      description
      diffStatsSummary { additions deletions fileCount }
      approvedBy { nodes { username } }
      notes(last: 40) { nodes { body createdAt system author { username } } }
      ${extra}
    }
  }
}`;
const REQUEST = detail(
  "commits(last: 20) { nodes { sha title authoredDate authorName } }",
  "jobs(first: 30) { nodes { name status webPath } }",
);
/** For an instance too old for the commits or jobs of a merge request. */
const REQUEST_CORE = detail("", "");

interface MergeDetail extends MergeNode {
  headPipeline: {
    status: string;
    jobs?: { nodes: { name: string | null; status: string | null; webPath: string | null }[] };
  } | null;
  description: string | null;
  diffStatsSummary: { additions: number; deletions: number; fileCount: number } | null;
  approvedBy: { nodes: { username: string }[] } | null;
  notes: {
    nodes: {
      body: string;
      createdAt: string;
      system: boolean;
      author: { username: string } | null;
    }[];
  } | null;
  commits?: {
    nodes: { sha: string; title: string | null; authoredDate: string; authorName: string | null }[];
  } | null;
}

/** One merge request with its description, pipeline jobs, commits and comments. */
export async function readGitLabRequest(
  options: GitLabApiOptions,
  slug: string,
  number: number,
  signal: AbortSignal,
): Promise<RepositoryRequestDetail> {
  const gitlab = reader(options, signal);
  const instance = gitlab.instance;
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  type Reply = { data?: { project: { mergeRequest: MergeDetail | null } | null } | null };
  const ask = (query: string) =>
    gitlab.request<Reply>("could not read the merge request", "POST", "/graphql", {
      query,
      variables: { path, iid: String(number) },
    });
  let reply = await ask(REQUEST);
  // A field this instance does not know fails the whole query: ask for less.
  if (!reply.data) reply = await ask(REQUEST_CORE);
  const mr = reply.data?.project?.mergeRequest;
  if (!mr) throw new ScmError("GitLab could not show the merge request.", 404);
  const origin = new URL(instance).origin;
  return {
    ...row(mr),
    provider: "gitlab",
    description: (mr.description ?? "").slice(0, REQUEST_TEXT_LIMIT),
    additions: mr.diffStatsSummary?.additions ?? null,
    deletions: mr.diffStatsSummary?.deletions ?? null,
    files: mr.diffStatsSummary?.fileCount ?? null,
    approvedBy: (mr.approvedBy?.nodes ?? []).map((person) => person.username),
    runs: (mr.headPipeline?.jobs?.nodes ?? []).map((job) => ({
      name: job.name ?? "",
      status: CHECKS[job.status ?? ""] ?? "pending",
      ...(job.webPath?.startsWith("/") &&
        !job.webPath.startsWith("//") && { url: origin + job.webPath }),
    })),
    commits: (mr.commits?.nodes ?? [])
      .map((commit) => ({
        sha: commit.sha,
        title: commit.title ?? "",
        author: commit.authorName,
        at: commit.authoredDate,
      }))
      .sort((a, b) => a.at.localeCompare(b.at)),
    notes: (mr.notes?.nodes ?? [])
      .filter((note) => !note.system)
      .slice(-20)
      .map((note) => ({
        author: note.author?.username ?? null,
        body: note.body.slice(0, REQUEST_TEXT_LIMIT),
        at: note.createdAt,
      })),
  };
}
