import {
  logExcerpt,
  REQUEST_TEXT_LIMIT,
  type ActivityComment,
  type ActivityNote,
  type ListedRequest,
  type RequestActivity,
} from "@af/core";
import {
  CONCLUSIONS,
  GitHubError,
  githubPost,
  githubProject,
  githubQuery,
  githubText,
} from "./github";

const OWN = `query {
  viewer {
    pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number updatedAt headRefOid isDraft isCrossRepository reviewDecision totalCommentsCount
        repository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

interface OwnReply {
  data?: {
    viewer: {
      pullRequests: {
        nodes: {
          number: number;
          updatedAt: string;
          headRefOid: string;
          isDraft: boolean;
          isCrossRepository: boolean;
          reviewDecision: string | null;
          totalCommentsCount: number | null;
          repository: { nameWithOwner: string };
          commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
        }[];
      };
    };
  };
}

/** The open pull requests this machine's GitHub account has in a repository, newest first. */
export async function ownGitHubRequests(
  slug: string,
  signal: AbortSignal,
): Promise<ListedRequest[]> {
  const project = githubProject(slug).toLowerCase();
  const reply = (await githubQuery(OWN, {}, signal)) as OwnReply;
  if (!reply.data) throw new Error("GitHub did not list the pull requests.");
  return reply.data.viewer.pullRequests.nodes
    .filter((pr) => pr.repository.nameWithOwner.toLowerCase() === project && !pr.isCrossRepository)
    .map((pr) => ({
      number: pr.number,
      fingerprint: [
        pr.headRefOid,
        pr.updatedAt,
        pr.isDraft,
        pr.reviewDecision,
        pr.totalCommentsCount,
        pr.commits.nodes.at(-1)?.commit.statusCheckRollup?.state,
      ].join(" "),
    }));
}

const NOTE = "fullDatabaseId body url authorAssociation author { __typename login }";
const ACTIVITY = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title url state isDraft isCrossRepository body
      headRefName baseRefName headRefOid
      author { login }
      reviewThreads(last: 50) {
        nodes {
          isResolved path line originalLine
          root: comments(first: 1) { nodes { fullDatabaseId diffHunk } }
          comments(last: 20) { nodes { ${NOTE} createdAt isMinimized } }
        }
      }
      reviews(last: 30) { nodes { ${NOTE} state submittedAt } }
      comments(last: 30) { nodes { ${NOTE} createdAt isMinimized } }
      commits(last: 1) {
        nodes {
          commit {
            committedDate
            statusCheckRollup {
              contexts(first: 100) {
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

interface NoteNode {
  fullDatabaseId: string | number;
  body: string;
  url: string;
  authorAssociation: string;
  author: { __typename: string; login: string } | null;
  createdAt?: string;
  submittedAt?: string | null;
  isMinimized?: boolean;
  state?: string;
}
interface ActivityReply {
  data?: {
    viewer: { login: string };
    repository: {
      pullRequest: {
        number: number;
        title: string;
        url: string;
        state: "OPEN" | "MERGED" | "CLOSED";
        isDraft: boolean;
        isCrossRepository: boolean;
        body: string;
        headRefName: string;
        baseRefName: string;
        headRefOid: string;
        author: { login: string } | null;
        reviewThreads: {
          nodes: {
            isResolved: boolean;
            path: string;
            line: number | null;
            originalLine: number | null;
            root: { nodes: { fullDatabaseId: string | number; diffHunk: string }[] };
            comments: { nodes: NoteNode[] };
          }[];
        };
        reviews: { nodes: NoteNode[] } | null;
        comments: { nodes: NoteNode[] };
        commits: {
          nodes: {
            commit: {
              committedDate: string;
              statusCheckRollup: {
                contexts: {
                  nodes: {
                    __typename: string;
                    name?: string;
                    status?: string;
                    conclusion?: string | null;
                    detailsUrl?: string | null;
                    context?: string;
                    state?: string;
                    targetUrl?: string | null;
                  }[];
                };
              } | null;
            };
          }[];
        };
      } | null;
    } | null;
  };
}

// Anyone can comment on a public repository. Only people with a part in it, and the apps
// installed on it, can put something in front of an agent.
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"];
const VERDICTS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
} as const;

export async function readGitHubActivity(
  slug: string,
  number: number,
  signal: AbortSignal,
): Promise<RequestActivity | null> {
  const project = githubProject(slug);
  const [owner, name] = project.split("/");
  const reply = (await githubQuery(ACTIVITY, { owner, name, number }, signal)) as ActivityReply;
  if (!reply.data) throw new Error("GitHub did not show the pull request.");
  const { viewer, repository } = reply.data;
  const pr = repository?.pullRequest;
  if (!pr) return null;
  const mine = (author: { login: string } | null) => author?.login === viewer.login;
  const counts = (note: NoteNode) =>
    !note.isMinimized &&
    (mine(note.author) ||
      note.author?.__typename === "Bot" ||
      TRUSTED.includes(note.authorAssociation));
  const said = (note: NoteNode): ActivityNote => ({
    id: String(note.fullDatabaseId),
    author: note.author?.login ?? null,
    mine: mine(note.author),
    body: note.body.slice(0, REQUEST_TEXT_LIMIT),
    at: note.createdAt ?? note.submittedAt ?? "",
    url: note.url,
  });
  const comments: ActivityComment[] = [
    ...pr.comments.nodes.filter(counts).map(said),
    // Each comment on a line belongs to a review of its own, mostly without a summary.
    ...(pr.reviews?.nodes ?? []).flatMap((review) => {
      const verdict = VERDICTS[review.state as keyof typeof VERDICTS];
      return verdict && review.body.trim() && counts(review)
        ? [{ ...said(review), id: "review-" + review.fullDatabaseId, verdict }]
        : [];
    }),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const head = pr.commits.nodes.at(-1)?.commit;
  const log = new RegExp(
    `^https://github\\.com/${project.replaceAll(".", "\\.")}/actions/runs/\\d+/job/(\\d+)`,
    "i",
  );
  return {
    provider: "github",
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state === "MERGED" ? "merged" : pr.state === "OPEN" ? "open" : "closed",
    draft: pr.isDraft,
    mine: mine(pr.author),
    sameRepo: !pr.isCrossRepository,
    sourceBranch: pr.headRefName,
    targetBranch: pr.baseRefName,
    headSha: pr.headRefOid,
    headAt: head?.committedDate ?? null,
    description: pr.body.slice(0, REQUEST_TEXT_LIMIT),
    checks: (head?.statusCheckRollup?.contexts.nodes ?? []).map((run) => {
      const url = (run.__typename === "CheckRun" ? run.detailsUrl : run.targetUrl) ?? "";
      return {
        name: run.name ?? run.context ?? "",
        status:
          run.__typename === "CheckRun"
            ? run.conclusion
              ? (CONCLUSIONS[run.conclusion] ?? "failed")
              : run.status === "IN_PROGRESS"
                ? "running"
                : "pending"
            : (CONCLUSIONS[run.state ?? ""] ?? "pending"),
        optional: false,
        url: /^https?:\/\//.test(url) ? url : null,
        log: log.exec(url)?.[1] ?? null,
      };
    }),
    threads: pr.reviewThreads.nodes.flatMap((thread) => {
      const root = thread.root.nodes[0];
      const notes = thread.comments.nodes.filter(counts).map(said);
      return root && notes.length
        ? [
            {
              // A reply is addressed to the comment that opened the thread.
              id: String(root.fullDatabaseId),
              resolved: thread.isResolved,
              path: thread.path,
              line: thread.line ?? thread.originalLine,
              hunk: root.diffHunk || null,
              notes,
            },
          ]
        : [];
    }),
    comments,
  };
}

/** Why a job of GitHub Actions failed, in the lines of its log that say so and its last ones. */
export async function readGitHubLog(slug: string, job: string, signal: AbortSignal) {
  if (!/^\d+$/.test(job)) return [];
  const text = await githubText(`repos/${githubProject(slug)}/actions/jobs/${job}/logs`, signal);
  const lines = text.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm, "").split("\n");
  // Cleaning up comes after the step that failed, and has errors of its own.
  const failed = lines.findLastIndex((line) => line.startsWith("##[error]"));
  return logExcerpt(
    lines
      .slice(0, failed + 1 || undefined)
      .join("\n")
      .replace(/^##\[(?:error|warning|group|endgroup)\]/gm, ""),
    { files: true, tail: 25 },
  ).map((line) => line.text);
}

/**
 * Posts a comment as this machine's GitHub account. `rejected` means GitHub refused it. Any
 * other failure leaves it unknown whether it was posted.
 */
export async function replyOnGitHub(
  slug: string,
  number: number,
  { thread, body }: { thread: string | null; body: string },
  signal: AbortSignal,
): Promise<{ url: string | null } | "rejected"> {
  if (thread !== null && !/^\d+$/.test(thread)) return "rejected";
  const root = `repos/${githubProject(slug)}/`;
  try {
    const posted = (await githubPost(
      root +
        (thread === null
          ? `issues/${number}/comments`
          : `pulls/${number}/comments/${thread}/replies`),
      { body },
      signal,
    )) as { html_url?: string };
    return { url: posted.html_url ?? null };
  } catch (error) {
    if (error instanceof GitHubError && error.status && error.status < 500) return "rejected";
    throw error;
  }
}
