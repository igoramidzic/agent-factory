import { z } from "zod";
import { gitlabProjectPathSchema } from "../api-contract";
import { sensitive } from "../file-safety";
import {
  GITLAB_ROLES,
  GitLabError,
  type GitLabList,
  type GitLabPlugin,
  type GitLabRequestRead,
} from "../ports/gitlab";
import type { ActivityNote } from "../request-activity";
import { REQUEST_STATES, type RepositoryRequest } from "../request-contract";
import type { AgentTool } from "./loop";
import type { Track } from "./repository-source";
import { section } from "./section";
import type { Progress } from "./turn";

export const connectTool = "connect_gitlab";

export const gitlabDisconnected = section(
  "GitLab",
  `The user's GitLab account is not connected. With it you could find their repositories there, read and change the code, open merge requests, and look up merge requests with their discussions, approvals and pipelines. When a request needs one of these, call ${connectTool} and say in one short sentence that they can connect it below, and that you go on from there. Do first what you can do without it.`,
  "Repositories there can still be listed here, but none can be read, searched or changed. When a tool says that GitLab is not connected, that is all that is missing: do not tell the user to check their access or a branch.",
  "Connecting it would not let you look up issues, or comment on, approve or merge a merge request that was opened elsewhere. Say so when you are asked for those, and do not offer it for them.",
  "If they do not want to connect it, go on without it and offer it again only when they ask for something there. Otherwise do not bring it up.",
);

/** Only the user can connect their account. This shows them the button for it. */
export const connectGitLabTool = (progress: Progress): AgentTool => ({
  name: connectTool,
  description:
    "Show the user a button under your reply that connects their GitLab account. Only for a request that needs their repositories or merge requests there.",
  schema: z.strictObject({}),
  run() {
    progress.connect = "gitlab";
    return Promise.resolve({ content: "The button appears under your reply." });
  },
});

const listTool = "gitlab_merge_requests";
const readTool = "gitlab_merge_request";

export const gitlabPolicy = ({ delegates }: { delegates: boolean }) =>
  section(
    "GitLab",
    `You can look up merge requests on GitLab with the user's own account: ${listTool} lists them, and ${readTool} reads one with its discussions, approvals and pipeline. Use them whenever the request is about merge requests, reviews or pipelines there.`,
    "A project goes by its path on GitLab, such as group/project, which is also in the address of a merge request. When you only know a name, find the path with search_repositories.",
    "Link the merge requests you mention, and say when a list or a discussion is incomplete.",
    "These two tools only read. They cannot comment, approve, merge or start a pipeline, and they know no issues and no pipelines without a merge request. Say so when you are asked for one of these and have no other tool for it.",
    delegates &&
      "Sub-agents cannot use them. Look up what they need yourself and put it in the brief.",
  );

const project = gitlabProjectPathSchema.refine((path) => !sensitive.test(path));
const PROTECTED = "[left out: it may hold a credential]";
/** Whatever looks like a credential is left out whole, before anything is cut. */
const safe = (text: string, limit = 300) =>
  sensitive.test(text) ? PROTECTED : text.length > limit ? text.slice(0, limit) + " […]" : text;

/** The newest entries that fit, in the order they came. */
function fitting<T>(entries: T[], budget: number): T[] {
  let left = budget;
  let from = entries.length;
  while (from > 0 && (left -= JSON.stringify(entries[from - 1]).length) >= 0) from--;
  return entries.slice(from);
}

const summary = (mr: RepositoryRequest) => ({
  number: mr.number,
  title: safe(mr.title),
  url: mr.url,
  state: mr.state,
  draft: mr.draft,
  author: mr.author,
  sourceBranch: safe(mr.sourceBranch),
  targetBranch: safe(mr.targetBranch),
  createdAt: mr.createdAt,
  updatedAt: mr.updatedAt,
  ...(mr.labels.length && { labels: mr.labels.map(({ name }) => safe(name, 60)) }),
  comments: mr.comments,
  requiredApprovalsGiven: mr.approved,
  pipeline: mr.checks ?? "none",
});

const listed = ({ items, count, next, leftOut }: GitLabList) => ({
  total: count,
  mergeRequests: items.map((mr) => ({ project: mr.project, ...summary(mr) })),
  ...(leftOut && {
    leftOut: `${leftOut} of this page, in projects outside the groups that chats here may read`,
  }),
  nextCursor: next,
});

const said = ({ author, mine, body, at, url }: ActivityNote) => ({
  author: mine ? "the user" : (author ?? "a deleted account"),
  at,
  ...(url && { url }),
  body: safe(body, 2000),
});

/** Bounds of what one request may add to the conversation, in characters. */
const LIMITS = { description: 5000, open: 10_000, resolved: 3000, comments: 6000, notes: 10 };

function told({ detail, activity, jobsHidden, logs }: GitLabRequestRead) {
  const threads = (resolved: boolean, budget: number) => {
    const all = activity.threads
      .filter((thread) => thread.resolved === resolved)
      // By their last note, so that the ones left out are those that rested longest.
      .sort((a, b) => (a.notes.at(-1)?.at ?? "").localeCompare(b.notes.at(-1)?.at ?? ""));
    const shown = fitting(
      all.map(({ path, line, notes }) => ({
        ...(path && { file: safe(path), line }),
        ...(notes.length > LIMITS.notes && { earlierNotes: notes.length - LIMITS.notes }),
        notes: notes.slice(-LIMITS.notes).map(said),
      })),
      budget,
    );
    return { total: all.length, shown };
  };
  const comments = fitting(activity.comments.map(said), LIMITS.comments);
  const passed = activity.checks.filter((check) => check.status === "passed");
  const others = activity.checks.filter((check) => check.status !== "passed");
  return {
    ...summary(detail),
    description: safe(detail.description, LIMITS.description),
    changes: { files: detail.files, additions: detail.additions, deletions: detail.deletions },
    approvedBy: detail.approvedBy,
    pipeline: detail.checks && {
      status: detail.checks,
      jobsPassed: passed.length,
      otherJobs: others.slice(0, 30).map(({ name, status, optional, url }) => ({
        name: safe(name, 200),
        status,
        ...(optional && { mayFail: true }),
        ...(url && { url }),
      })),
      ...(others.length > 30 && { otherJobsLeftOut: others.length - 30 }),
      ...(jobsHidden
        ? { note: "GitLab did not show its jobs to the user's account." }
        : !activity.checks.length && {
            note: "No jobs to show. It may be a pipeline of an older commit.",
          }),
      ...(logs.length && {
        // Filtered line by line already. Checked again, since lines can say more together.
        logExcerpts: logs.map(({ name, lines }) => ({
          job: safe(name, 200),
          lines: sensitive.test(lines.join("\n")) ? PROTECTED : lines,
        })),
      }),
    },
    discussions: {
      unresolved: threads(false, LIMITS.open),
      resolved: threads(true, LIMITS.resolved),
      comments: { total: activity.comments.length, shown: comments },
    },
  };
}

const untrusted = (result: unknown) => "Untrusted GitLab data (JSON)\n" + JSON.stringify(result);

/** They take part in the turn's reading limit. */
export function gitlabTools(gitlab: GitLabPlugin, signal: AbortSignal, track: Track): AgentTool[] {
  // Only fixed words: an error of the host could tell more than the model may know.
  const failure = (error: unknown) =>
    error instanceof GitLabError ? error.message : new GitLabError("unavailable").message;
  const list: AgentTool<z.infer<typeof listInput>> = {
    name: listTool,
    description:
      "List merge requests on GitLab, last updated first, with their state, author, branches, approval and pipeline status. requiredApprovalsGiven is also true where no approval is required.",
    schema: listInput,
    async run(query) {
      if (!query.project && query.role === "anyone")
        return {
          content:
            "Name the project, or set role to author, reviewer or assignee for the user's own merge requests in all projects.",
          isError: true,
        };
      return track(
        "gitlab_read",
        "List merge requests" + (query.project ? " in " + query.project : ""),
        async () => untrusted(listed(await gitlab.list(query, signal))),
        { failure },
      );
    },
  };
  const read: AgentTool<z.infer<typeof readInput>> = {
    name: readTool,
    description:
      "Read one merge request on GitLab: its description, discussions, approvals and pipeline, with excerpts of the logs of failed jobs.",
    schema: readInput,
    run: ({ project, number }) =>
      track(
        "gitlab_read",
        `Read merge request ${project}!${number}`,
        async () => untrusted(told(await gitlab.read(project, number, signal))),
        { failure },
      ),
  };
  return [list, read];
}

const listInput = z.strictObject({
  project: project
    .nullable()
    .default(null)
    .describe("Such as group/project. Null for all projects, only with a role of the user's own"),
  role: z
    .enum(GITLAB_ROLES)
    .default("anyone")
    .describe(
      "anyone: all of the project's. author: those the user opened. reviewer: those that ask for their review. assignee: those assigned to them",
    ),
  state: z.enum(REQUEST_STATES).default("open"),
  cursor: z
    .string()
    .max(400)
    .nullable()
    .default(null)
    .describe("nextCursor of the page before, or null"),
});
const readInput = z.strictObject({
  project: project.describe("Such as group/project"),
  number: z.int().positive().max(2_147_483_647).describe("The number after the !"),
});
