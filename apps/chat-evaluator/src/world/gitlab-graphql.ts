/** The GraphQL of the simulated GitLab. It tells the queries of chats and of the index apart by their words. */

import { PERSON } from "@af/chat-cases";
import {
  headOf,
  jobsOf,
  pipelineOf,
  requestUrl,
  type MergeRequest,
  type Project,
} from "./gitlab-projects";
import type { Answer } from "./gitlab-rest";

const page = <T>(nodes: T[]) => ({
  count: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});

/** As the codebase index asks for it. */
const indexed = async (project: Project) => ({
  id: `gid://gitlab/Project/${project.id}`,
  fullPath: project.path,
  description: project.description,
  topics: [],
  archived: false,
  userPermissions: { downloadCode: true, pushCode: project.access === "write" },
  repository: {
    rootRef: "main",
    empty: false,
    tree: { lastCommit: { sha: await headOf(project, "main") } },
  },
});
const all = (found: Project[]) => Promise.all(found.map(indexed));

/** As the lists and pages of merge requests ask for it. */
async function mergeNode(project: Project, request: MergeRequest) {
  const head = await headOf(project, request.source);
  const pipeline = pipelineOf(request, head);
  const jobs = pipeline ? jobsOf(project, pipeline) : [];
  const range = `${request.target}...${request.source}`;
  const [stat = "", log = ""] = head
    ? await Promise.all([
        project.git("diff", "--numstat", range),
        project.git("log", "--format=%H%x09%aI%x09%an%x09%s", `main..${request.source}`),
      ])
    : [];
  const lines = stat.split("\n").filter(Boolean);
  const total = (at: 0 | 1) =>
    lines.reduce((sum, line) => sum + (Number(line.split("\t")[at]) || 0), 0);
  const counted = (...statuses: string[]) => ({
    count: jobs.filter(({ status }) => !statuses.length || statuses.includes(status)).length,
  });
  const notes = request.discussions.flatMap((discussion) => discussion.notes);
  return {
    iid: String(request.iid),
    title: request.title,
    webUrl: requestUrl(project, request),
    draft: request.draft,
    state: request.state,
    createdAt: request.created,
    updatedAt: request.updated,
    sourceBranch: request.source,
    targetBranch: request.target,
    author: { username: request.author },
    labels: { nodes: [] },
    userNotesCount: notes.length,
    approved: request.approvedBy.length > 0,
    headPipeline: pipeline
      ? {
          id: `gid://gitlab/Ci::Pipeline/${pipeline.id}`,
          status: pipeline.status.toUpperCase(),
          jobs: {
            nodes: jobs.map((job) => ({
              name: job.name,
              status: job.status.toUpperCase(),
              webPath: new URL(job.web_url).pathname,
            })),
          },
          all: counted(),
          passed: counted("success"),
          idle: counted("skipped", "manual"),
        }
      : null,
    description: request.description,
    diffHeadSha: head ?? null,
    sourceProjectId: project.id,
    targetProjectId: project.id,
    diffStatsSummary: { additions: total(0), deletions: total(1), fileCount: lines.length },
    approvedBy: { nodes: request.approvedBy.map((username) => ({ username })) },
    notes: {
      nodes: notes.map(({ body, created_at, author }) => ({
        body,
        createdAt: created_at,
        system: false,
        author,
      })),
    },
    commits: {
      nodes: log
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [sha, authoredDate, authorName, ...title] = line.split("\t");
          return { sha, authoredDate, authorName, title: title.join("\t") };
        }),
    },
    project: { fullPath: project.path },
  };
}

/** What GraphQL answers, or nothing for a query that it does not know. */
export async function graphql(
  projects: Project[],
  query: string,
  variables: Record<string, unknown>,
): Promise<Answer | undefined> {
  const wanted = (request: MergeRequest) => {
    const { state, branches, iids } = variables as {
      state?: string | null;
      branches?: string[] | null;
      iids?: string[];
    };
    return (
      (!state || request.state === state) &&
      (!branches || branches.includes(request.source)) &&
      (!iids || iids.includes(String(request.iid)))
    );
  };
  if (/^\s*\w+[^{]*\{\s*currentUser\s*\{/.test(query)) {
    const path = variables.path as string | null | undefined;
    const mine = (request: MergeRequest) =>
      query.includes("reviewRequestedMergeRequests")
        ? request.reviewers.includes(PERSON.username)
        : query.includes("authoredMergeRequests") && request.author === PERSON.username;
    const nodes = await Promise.all(
      projects
        .filter((project) => !path || project.path === path)
        .flatMap((project) =>
          project.requests
            .filter((request) => mine(request) && wanted(request))
            .map((request) => mergeNode(project, request)),
        ),
    );
    const list = page(nodes);
    return {
      json: { data: { currentUser: { mergeRequests: list, authoredMergeRequests: list } } },
    };
  }
  if (/\bprojects\(ids:/.test(query)) {
    const wantedIds = variables.ids as string[];
    const found = projects.filter(({ id }) => wantedIds.includes(`gid://gitlab/Project/${id}`));
    return { json: { data: { projects: { nodes: await all(found) } } } };
  }
  if (/\bgroup\(fullPath:/.test(query)) {
    const found = projects.filter(({ path }) => path.startsWith(`${String(variables.name)}/`));
    const group = found.length ? { projects: page(await all(found)) } : null;
    return { json: { data: { group } } };
  }
  if (/\bproject\(fullPath:/.test(query)) {
    const project = projects.find(({ path }) => path === (variables.path ?? variables.name));
    if (!project) return { json: { data: { project: null } } };
    if (variables.name) return { json: { data: { project: await indexed(project) } } };
    if (variables.iid !== undefined) {
      const request = project.requests.find(({ iid }) => String(iid) === variables.iid);
      const mergeRequest = request ? await mergeNode(project, request) : null;
      return { json: { data: { project: { mergeRequest } } } };
    }
    const found = project.requests.filter(wanted);
    const count = (state?: string) => ({
      count: project.requests.filter((request) => !state || request.state === state).length,
    });
    return {
      json: {
        data: {
          project: {
            webUrl: project.url,
            open: count("opened"),
            merged: count("merged"),
            closed: count("closed"),
            all: count(),
            mergeRequests: page(
              await Promise.all(found.map((request) => mergeNode(project, request))),
            ),
          },
        },
      },
    };
  }
  return;
}
