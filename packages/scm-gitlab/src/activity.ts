import {
  gitlabProjectPathSchema,
  logExcerpt,
  REQUEST_TEXT_LIMIT,
  type ActivityCheck,
  type ActivityNote,
  type ListedRequest,
  type RequestActivity,
} from "@af/core";
import { ScmError, type GitLabApi, type GitLabApiOptions } from "./api";
import { projectPath } from "./gitlab";
import { reader } from "./requests";
import { readTrace } from "./review-ci";

const OWN = `query($path: String!) {
  currentUser {
    authoredMergeRequests(projectPath: $path, state: opened, first: 50, sort: UPDATED_DESC) {
      nodes {
        iid updatedAt diffHeadSha draft approved userNotesCount sourceProjectId targetProjectId
        headPipeline { id status }
      }
    }
  }
}`;

interface OwnReply {
  data?: {
    currentUser: {
      authoredMergeRequests: {
        nodes: {
          iid: string;
          updatedAt: string;
          diffHeadSha: string | null;
          draft: boolean;
          approved: boolean | null;
          userNotesCount: number | null;
          sourceProjectId: number | null;
          targetProjectId: number;
          headPipeline: { id: string; status: string } | null;
        }[];
      } | null;
    } | null;
  };
}

/** The open merge requests the token's account has in a project, newest first. */
export async function ownGitLabRequests(
  options: GitLabApiOptions,
  slug: string,
  signal: AbortSignal,
): Promise<ListedRequest[]> {
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const reply = await reader(options, signal).request<OwnReply>(
    "could not list merge requests",
    "POST",
    "/graphql",
    { query: OWN, variables: { path } },
  );
  const own = reply.data?.currentUser?.authoredMergeRequests;
  if (!own) throw new ScmError("GitLab could not list merge requests.");
  return own.nodes
    .filter((mr) => mr.sourceProjectId === mr.targetProjectId)
    .map((mr) => ({
      number: Number(mr.iid),
      fingerprint: [
        mr.diffHeadSha,
        mr.updatedAt,
        mr.draft,
        mr.approved,
        mr.userNotesCount,
        mr.headPipeline?.id,
        mr.headPipeline?.status,
      ].join(" "),
    }));
}

interface MergeRequest {
  iid: number;
  title: string;
  web_url: string;
  state: string;
  draft?: boolean;
  description: string | null;
  source_branch: string;
  target_branch: string;
  sha: string | null;
  source_project_id: number | null;
  target_project_id: number;
  author: { username: string } | null;
  head_pipeline?: {
    id: number;
    project_id: number;
    sha: string;
    status: string;
    created_at?: string;
    web_url?: string;
  } | null;
}
interface Note {
  id: number;
  body: string;
  created_at: string;
  system: boolean;
  internal?: boolean;
  confidential?: boolean;
  resolvable?: boolean;
  resolved?: boolean;
  author: { username: string } | null;
  position?: {
    new_path?: string | null;
    new_line?: number | null;
    old_path?: string | null;
    old_line?: number | null;
  } | null;
}
interface Discussion {
  id: string;
  notes: Note[];
}

const STATUS: Record<string, ActivityCheck["status"]> = {
  success: "passed",
  failed: "failed",
  running: "running",
  canceling: "running",
  canceled: "canceled",
  skipped: "skipped",
  manual: "manual",
  // It waits for its time to come, not for the rest of the pipeline.
  scheduled: "manual",
};
const GOING = ["created", "waiting_for_resource", "preparing", "pending", "running", "canceling"];
const PAGES = 5;

async function pipelineChecks(
  gitlab: GitLabApi,
  root: string,
  mr: MergeRequest,
): Promise<ActivityCheck[]> {
  const pipeline = mr.head_pipeline;
  if (!pipeline) return [];
  if (pipeline.sha !== mr.sha) {
    // A pipeline for the merged result runs on a commit of its own. Any other is out of date.
    const commit = await gitlab.request<{ parent_ids: string[] }>(
      "could not read the pipeline's commit",
      "GET",
      `${root}/repository/commits/${encodeURIComponent(pipeline.sha)}`,
    );
    if (!mr.sha || !commit.parent_ids.includes(mr.sha)) return [];
  }
  const jobs = await gitlab.request<
    { id: number; name: string; status: string; allow_failure?: boolean; web_url?: string }[]
  >(
    "could not list the pipeline's jobs",
    "GET",
    `/projects/${pipeline.project_id}/pipelines/${pipeline.id}/jobs?include_retried=false&per_page=100`,
  );
  const over = !GOING.includes(pipeline.status);
  const checks = jobs.map((job): ActivityCheck => ({
    name: job.name,
    // Behind a job that waits for a person, the rest is only created and never starts.
    status: STATUS[job.status] ?? (over ? "skipped" : "pending"),
    optional: job.allow_failure === true,
    url: job.web_url ?? null,
    log: `${pipeline.project_id}/${job.id}`,
  }));
  // It can also fail before it has jobs, or in a pipeline that it started.
  if (
    pipeline.status === "failed" &&
    !checks.some((check) => check.status === "failed" && !check.optional)
  )
    checks.push({
      name: "pipeline",
      status: "failed",
      optional: false,
      url: pipeline.web_url ?? null,
      log: null,
    });
  return checks;
}

export async function readGitLabActivity(
  options: GitLabApiOptions,
  slug: string,
  number: number,
  signal: AbortSignal,
  /** Without `checks` it asks for no pipeline. That of a fork can be hidden from the account. */
  { checks: withChecks = true } = {},
): Promise<RequestActivity | null> {
  const gitlab = reader(options, signal);
  const root =
    "/projects/" +
    encodeURIComponent(gitlabProjectPathSchema.parse(projectPath(slug, options.url)));
  const route = `${root}/merge_requests/${number}`;
  const discussions = async () => {
    const all: Discussion[] = [];
    for (let page = 1; page <= PAGES; page++) {
      const next = await gitlab.request<Discussion[]>(
        "could not read the discussions",
        "GET",
        `${route}/discussions?per_page=100&page=${page}`,
      );
      all.push(...next);
      if (next.length < 100) break;
    }
    return all;
  };
  let mr: MergeRequest;
  try {
    mr = await gitlab.request<MergeRequest>("could not read the merge request", "GET", route);
  } catch (error) {
    if (error instanceof ScmError && error.status === 404) return null;
    throw error;
  }
  const [user, talk, checks] = await Promise.all([
    gitlab.request<{ username: string }>("could not read the account", "GET", "/user"),
    discussions(),
    withChecks ? pipelineChecks(gitlab, root, mr) : [],
  ]);
  const said = (note: Note): ActivityNote => ({
    id: String(note.id),
    author: note.author?.username ?? null,
    mine: note.author?.username === user.username,
    body: note.body.slice(0, REQUEST_TEXT_LIMIT),
    at: note.created_at,
    url: `${mr.web_url}#note_${note.id}`,
  });
  const written = talk
    .map(({ id, notes }) => ({
      id,
      notes: notes.filter((note) => !note.system && !note.internal && !note.confidential),
    }))
    .filter(({ notes }) => notes.length);
  const thread = ({ notes }: Discussion) => notes.some((note) => note.resolvable);
  return {
    provider: "gitlab",
    number: mr.iid,
    title: mr.title,
    url: mr.web_url,
    // `locked` is a merge request in the middle of being merged.
    state: mr.state === "opened" ? "open" : mr.state === "merged" ? "merged" : "closed",
    draft: mr.draft ?? false,
    mine: mr.author?.username === user.username,
    sameRepo: mr.source_project_id === mr.target_project_id,
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    headSha: mr.sha ?? "",
    headAt: mr.head_pipeline?.created_at ?? null,
    description: (mr.description ?? "").slice(0, REQUEST_TEXT_LIMIT),
    checks,
    threads: written.filter(thread).map(({ id, notes }) => {
      const position = notes[0]?.position;
      return {
        id,
        resolved: notes.filter((note) => note.resolvable).every((note) => note.resolved === true),
        path: position?.new_path ?? position?.old_path ?? null,
        line: position?.new_line ?? position?.old_line ?? null,
        hunk: null,
        notes: notes.map(said),
      };
    }),
    comments: written
      .filter((discussion) => !thread(discussion))
      .flatMap(({ notes }) => notes.map(said))
      .sort((a, b) => a.at.localeCompare(b.at)),
  };
}

/** Why a job failed, in the lines of its log that say so and its last ones. */
export async function readGitLabLog(
  options: GitLabApiOptions,
  log: string,
  signal: AbortSignal,
): Promise<string[]> {
  const [, project, job] = /^(\d+)\/(\d+)$/.exec(log) ?? [];
  if (!project || !job) return [];
  const text = await readTrace(options, Number(project), Number(job), signal);
  // The runner's own closing lines say nothing about the job.
  const end = text.search(/^.*Cleaning up project directory/m);
  return logExcerpt(end < 0 ? text : text.slice(0, end), {
    hide: options.token,
    files: true,
    tail: 25,
  }).map((line) => line.text);
}

/**
 * Posts a comment as the token's account. `rejected` means GitLab refused it. Any other
 * failure leaves it unknown whether it was posted.
 */
export async function replyOnGitLab(
  options: GitLabApiOptions,
  slug: string,
  number: number,
  { thread, body }: { thread: string | null; body: string },
  signal: AbortSignal,
): Promise<{ url: string | null } | "rejected"> {
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const route = `/projects/${encodeURIComponent(path)}/merge_requests/${number}`;
  try {
    const note = await reader(options, signal).request<{ id: number }>(
      "could not post the reply",
      "POST",
      thread === null
        ? route + "/notes"
        : `${route}/discussions/${encodeURIComponent(thread)}/notes`,
      { body },
    );
    return {
      url: `${options.url.replace(/\/+$/, "")}/${path}/-/merge_requests/${number}#note_${note.id}`,
    };
  } catch (error) {
    if (error instanceof ScmError && error.status && error.status >= 400 && error.status < 500)
      return "rejected";
    throw error;
  }
}
