import {
  gitlabProjectPathSchema,
  REQUEST_PAGE_SIZE,
  type RepositoryRequests,
  type RepositoryRequestsQuery,
} from "@af/core";
import { createGitLabApi, ScmError, type GitLabApiOptions } from "./api";
import { projectPath } from "./gitlab";

const REQUESTS = `query($path: ID!, $state: MergeRequestState, $after: String) {
  project(fullPath: $path) {
    webUrl
    open: mergeRequests(state: opened) { count }
    merged: mergeRequests(state: merged) { count }
    closed: mergeRequests(state: closed) { count }
    all: mergeRequests { count }
    mergeRequests(state: $state, first: ${REQUEST_PAGE_SIZE}, after: $after, sort: UPDATED_DESC) {
      pageInfo { hasNextPage endCursor }
      nodes {
        iid title webUrl draft state createdAt updatedAt sourceBranch targetBranch
        author { username }
        labels(first: 8) { nodes { title color } }
        userNotesCount approved
        headPipeline { status }
      }
    }
  }
}`;

interface Counted {
  count: number;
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
        nodes: {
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
        }[];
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

/**
 * A project's merge requests with the count behind each state, in one GraphQL query.
 * The token decides what is visible: pass the caller's own where people sign in with GitLab.
 */
export async function listGitLabRequests(
  options: GitLabApiOptions,
  slug: string,
  { state, cursor }: RepositoryRequestsQuery,
  signal: AbortSignal,
): Promise<RepositoryRequests> {
  const transport = options.fetch ?? fetch;
  const gitlab = createGitLabApi({
    ...options,
    fetch: (url, init) =>
      transport(url, {
        ...init,
        redirect: "error",
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      }),
  });
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const reply = await gitlab.request<Reply>("could not list merge requests", "POST", "/graphql", {
    query: REQUESTS,
    variables: {
      path,
      state: state === "all" ? null : state === "open" ? "opened" : state,
      after: cursor ?? null,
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
    items: page.nodes.map((mr) => ({
      number: Number(mr.iid),
      title: mr.title,
      url: mr.webUrl,
      state: mr.state === "merged" ? "merged" : mr.state === "closed" ? "closed" : "open",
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
      checks: mr.headPipeline ? (CHECKS[mr.headPipeline.status] ?? "pending") : null,
    })),
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  };
}
