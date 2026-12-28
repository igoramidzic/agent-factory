import type { ChangedFile } from "@af/core";
import {
  GitHubError,
  githubPatch,
  githubPost,
  githubProject,
  githubQuery,
  githubRead,
  readGitHubActivity,
} from "@af/scm-git";
import {
  NoAccessError,
  type CommentPlace,
  type ListChanges,
  type Progress,
  type Reply,
  type ReviewHost,
} from "./host";

const PAGE = 100;
/** The first comments of a thread, the one that opened it among them. */
const REPLIES = 30;
/** GitHub itself shows no more files of a pull request than these. */
const FILE_PAGES = 3;

const CHANGED = `query($query: String!) {
  search(type: ISSUE, first: ${PAGE}, query: $query) {
    pageInfo { hasNextPage }
    nodes {
      ... on PullRequest {
        number url state isDraft isCrossRepository headRefOid createdAt updatedAt
        author { login }
        repository { databaseId nameWithOwner }
      }
    }
  }
}`;
interface ChangedReply {
  data?: {
    search: {
      pageInfo: { hasNextPage: boolean };
      nodes: {
        number: number;
        url: string;
        state: "OPEN" | "CLOSED" | "MERGED";
        isDraft: boolean;
        isCrossRepository: boolean;
        headRefOid: string;
        createdAt: string;
        updatedAt: string;
        author: { login: string } | null;
        repository: { databaseId: number; nameWithOwner: string };
      }[];
    };
  };
}

// Only GraphQL knows threads. It finds one by the comment that opened it.
const THREADS = `query($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(last: 100, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { id isResolved comments(first: 1) { nodes { fullDatabaseId } } }
      }
    }
  }
}`;
interface ThreadsReply {
  data?: {
    repository: {
      pullRequest: {
        reviewThreads: {
          pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
          nodes: {
            id: string;
            isResolved: boolean;
            comments: { nodes: { fullDatabaseId: string | number }[] };
          }[];
        };
      } | null;
    } | null;
  };
}
const REACTIONS = "fullDatabaseId reactionGroups { content reactors { totalCount } }";
const FEEDBACK = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state headRefOid
      comments(last: ${PAGE}) { nodes { ${REACTIONS} } }
      reviewThreads(last: ${PAGE}) {
        nodes {
          isResolved
          opening: comments(first: 1) { nodes { ${REACTIONS} } }
          replies: comments(first: ${REPLIES}) { nodes { body author { login __typename } } }
        }
      }
    }
  }
}`;
interface ReactedComment {
  fullDatabaseId: string | number;
  reactionGroups: { content: string; reactors: { totalCount: number } }[] | null;
}
interface FeedbackReply {
  data?: {
    repository: {
      pullRequest: {
        state: "OPEN" | "CLOSED" | "MERGED";
        headRefOid: string;
        comments: { nodes: ReactedComment[] };
        reviewThreads: {
          nodes: {
            isResolved: boolean;
            opening: { nodes: ReactedComment[] };
            replies: {
              nodes: { body: string; author: { login: string; __typename: string } | null }[];
            };
          }[];
        };
      } | null;
    } | null;
  };
}
const RESOLVE = `mutation($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } }
}`;

const PROGRESS: Record<Progress, string> = {
  reviewing: "EYES",
  done: "THUMBS_UP",
  failed: "CONFUSED",
};
const OWN_REACTIONS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id reactionGroups { content viewerHasReacted } }
  }
}`;
interface OwnReactionsReply {
  data?: {
    repository: {
      pullRequest: {
        id: string;
        reactionGroups: { content: string; viewerHasReacted: boolean }[] | null;
      } | null;
    } | null;
  };
}
const react = (change: "addReaction" | "removeReaction") =>
  `mutation($subject: ID!, $content: ReactionContent!) {
  ${change}(input: { subjectId: $subject, content: $content }) { clientMutationId }
}`;

interface PullFile {
  sha: string | null;
  filename: string;
  previous_filename?: string;
  status: string;
  changes: number;
  patch?: string;
}
const EMPTY_FILE = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const STATUS: Record<string, ChangedFile["status"]> = {
  added: "added",
  copied: "added",
  removed: "removed",
  renamed: "renamed",
};

function changed(file: PullFile): ChangedFile {
  const status = STATUS[file.status] ?? "modified";
  // Without a patch there is a change too large to show, one that is not text, or none at all.
  const whole = file.patch !== undefined || status === "renamed" || file.sha === EMPTY_FILE;
  return {
    oldPath: file.previous_filename ?? file.filename,
    newPath: file.filename,
    status,
    patch: file.patch ?? "",
    ...(file.patch === undefined && file.changes > 0
      ? { omitted: "too large" as const }
      : !whole && { omitted: "binary" as const }),
  };
}

function position({ diff, line, replaces }: CommentPlace) {
  // What it suggests replaces every line it stands on.
  const { from, to } = replaces ?? { from: line.new, to: line.new };
  return {
    commit_id: diff.head,
    path: line.newPath,
    ...(to === null ? { side: "LEFT", line: line.old } : { side: "RIGHT", line: to }),
    ...(from !== to && { start_line: from, start_side: "RIGHT" }),
  };
}

/** Tells a refusal from an answer that never came. Signed out, the CLI gives no status. */
async function access<T>(call: Promise<unknown>): Promise<T> {
  try {
    return (await call) as T;
  } catch (error) {
    if (error instanceof GitHubError && [undefined, 401, 403, 404].includes(error.status))
      throw new NoAccessError();
    throw error;
  }
}

/** Lists the pull requests of an owner's repositories, or of a single one. */
export const githubChanges: ListChanges = async (name, since, signal) => {
  const from = since.toISOString().slice(0, 19) + "Z";
  const place = `${name.includes("/") ? "repo" : "user"}:${name}`;
  const reply = await access<ChangedReply>(
    githubQuery(
      CHANGED,
      { query: `is:pr archived:false ${place} updated:>=${from} sort:updated-asc` },
      signal,
    ),
  );
  if (!reply.data) throw new GitHubError(502);
  const { pageInfo, nodes } = reply.data.search;
  const last = nodes.at(-1);
  return {
    // It searches by whole seconds, so the last one is listed again unless nothing else is left.
    next:
      pageInfo.hasNextPage && last
        ? new Date(Math.max(Date.parse(last.updatedAt), Date.parse(from) + 1000))
        : null,
    requests: nodes.map((pr) => ({
      projectId: String(pr.repository.databaseId),
      project: pr.repository.nameWithOwner,
      number: pr.number,
      url: pr.url,
      author: pr.author?.login ?? null,
      createdAt: pr.createdAt,
      headSha: pr.headRefOid,
      open: pr.state === "OPEN",
      draft: pr.isDraft,
      outside: pr.isCrossRepository,
    })),
  };
};

/** A repository's pull requests, as this machine's GitHub account reviews them. */
export function githubHost(slug: string): ReviewHost {
  const project = githubProject(slug);
  const [owner, name] = project.split("/");
  const root = `repos/${project}`;
  /** GitHub refuses what it cannot place or accept with one of these. */
  const refused = (error: unknown) => {
    if (!(error instanceof GitHubError && [400, 409, 413, 422].includes(error.status!)))
      throw error;
    return "rejected" as const;
  };
  return {
    provider: "github",
    async pushedAt(_number, head, signal) {
      const { commit } = await access<{ commit: { committer: { date: string } | null } }>(
        githubRead(`${root}/commits/${head}`, signal),
      );
      return commit.committer && new Date(commit.committer.date);
    },
    read: (number, signal) => access(readGitHubActivity(slug, number, signal)),
    async diff(number, head, signal) {
      const files: PullFile[] = [];
      let partial = true;
      for (let page = 1; page <= FILE_PAGES && partial; page++) {
        const next = await access<PullFile[]>(
          githubRead(`${root}/pulls/${number}/files?per_page=${PAGE}&page=${page}`, signal),
        );
        files.push(...next);
        partial = next.length === PAGE;
      }
      // Read last, it says whether the files were those of this commit.
      const pr = await access<{
        changed_files: number;
        head: { sha: string };
        base: { sha: string };
      }>(githubRead(`${root}/pulls/${number}`, signal));
      if (pr.head.sha !== head) return null;
      return {
        base: pr.base.sha,
        start: pr.base.sha,
        head,
        files: files.map(changed),
        partial: files.length < pr.changed_files,
      };
    },
    async comment(number, at, body, signal) {
      const route = at ? `pulls/${number}/comments` : `issues/${number}/comments`;
      try {
        const posted = await access<{ id: number; html_url?: string }>(
          githubPost(`${root}/${route}`, { body, ...(at && position(at)) }, signal),
        );
        return { thread: String(posted.id), url: posted.html_url ?? null };
      } catch (error) {
        return refused(error);
      }
    },
    async resolve(number, thread, signal) {
      let before: string | null = null;
      do {
        const reply: ThreadsReply = await access(
          githubQuery(THREADS, { owner, name, number, before }, signal),
        );
        const page = reply.data?.repository?.pullRequest?.reviewThreads;
        const found = page?.nodes.find(
          ({ comments }) => String(comments.nodes[0]?.fullDatabaseId) === thread,
        );
        if (found) {
          if (found.isResolved) return true;
          try {
            await access(githubQuery(RESOLVE, { thread: found.id }, signal));
            return true;
          } catch (error) {
            // Only the request's author and people who can write may.
            if (error instanceof NoAccessError) return false;
            throw error;
          }
        }
        before = page?.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null;
      } while (before);
      return false;
    },
    async summarize(number, note, body, signal) {
      try {
        if (note && /^\d+$/.test(note)) {
          const updated = await access(
            githubPatch(`${root}/issues/comments/${note}`, { body }, signal),
          ).catch((error: unknown) => {
            // Someone deleted it, or another account wrote it.
            if (error instanceof NoAccessError) return null;
            throw error;
          });
          if (updated) return note;
        }
        const { id } = await access<{ id: number }>(
          githubPost(`${root}/issues/${number}/comments`, { body }, signal),
        );
        return String(id);
      } catch (error) {
        refused(error);
        return null;
      }
    },
    async feedback(number, signal) {
      const reply = await access<FeedbackReply>(
        githubQuery(FEEDBACK, { owner, name, number }, signal),
      );
      const pr = reply.data?.repository?.pullRequest;
      if (!pr) return null;
      const said = (comment: ReactedComment, resolved = false, replies: Reply[] = []) => ({
        thread: String(comment.fullDatabaseId),
        note: String(comment.fullDatabaseId),
        resolved,
        reactions: (comment.reactionGroups ?? []).flatMap(({ content, reactors }) =>
          Array.from({ length: reactors.totalCount }, () => content),
        ),
        replies,
      });
      return {
        ended: pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : null,
        headSha: pr.headRefOid,
        comments: [
          ...pr.comments.nodes.map((comment) => said(comment)),
          ...pr.reviewThreads.nodes.flatMap(({ isResolved, opening, replies }) =>
            opening.nodes.map((comment) =>
              said(
                comment,
                isResolved,
                replies.nodes
                  .slice(1)
                  .filter(({ author }) => author?.__typename !== "Bot")
                  .map(({ author, body }) => ({ author: author?.login ?? null, body })),
              ),
            ),
          ),
        ],
      };
    },
    async reactions(number, signal) {
      const reply = await access<OwnReactionsReply>(
        githubQuery(OWN_REACTIONS, { owner, name, number }, signal),
      );
      const pr = reply.data?.repository?.pullRequest;
      if (!pr) throw new GitHubError(404);
      const own = new Set(
        (pr.reactionGroups ?? []).flatMap(({ content, viewerHasReacted }) =>
          viewerHasReacted ? [content] : [],
        ),
      );
      const send = (change: Parameters<typeof react>[0]) => (progress: Progress) =>
        access(githubQuery(react(change), { subject: pr.id, content: PROGRESS[progress] }, signal));
      return {
        own: (Object.keys(PROGRESS) as Progress[]).filter((key) => own.has(PROGRESS[key])),
        add: send("addReaction"),
        remove: send("removeReaction"),
      };
    },
  };
}
