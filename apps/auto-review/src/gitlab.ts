import { gitlabProjectPathSchema } from "@af/core";
import {
  gitlabChangedFiles,
  gitlabReader,
  projectPath,
  readGitLabActivity,
  ScmError,
  type GitLabApiOptions,
  type GitLabChange,
  type GitLabVersion,
} from "@af/scm-gitlab";
import {
  NoAccessError,
  type CommentFeedback,
  type CommentPlace,
  type ListChanges,
  type Progress,
  type ReviewHost,
} from "./host";

const PAGE = 100;
/** The first notes of a thread, the one that opened it among them. */
const REPLIES = 30;

interface ListedMergeRequest {
  iid: number;
  project_id: number;
  /** `locked` while it is being merged. */
  state: "opened" | "closed" | "merged" | "locked";
  created_at: string;
  updated_at: string;
  web_url: string;
  draft?: boolean;
  /** Null while its source branch has nothing of its own. */
  sha: string | null;
  references: { full: string };
  author: { username: string } | null;
}
interface Discussion {
  id: string;
  notes: { id: number }[];
}

/** The lines of a change that a comment names, as GitLab identifies them. */
function position({ diff, line }: CommentPlace) {
  return {
    position_type: "text",
    base_sha: diff.base,
    start_sha: diff.start,
    head_sha: diff.head,
    old_path: line.oldPath,
    new_path: line.newPath,
    // An unchanged line needs both numbers, a changed one only its own.
    ...(line.old !== null && { old_line: line.old }),
    ...(line.new !== null && { new_line: line.new }),
  };
}

const FEEDBACK = `query($project: ID!, $number: String!, $after: String) {
  project(fullPath: $project) {
    mergeRequest(iid: $number) {
      state diffHeadSha
      discussions(first: ${PAGE}, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id resolved
          opening: notes(first: 1) { nodes { id awardEmoji { nodes { name } } } }
          replies: notes(first: ${REPLIES}) { nodes { system body author { username bot } } }
        }
      }
    }
  }
}`;
interface FeedbackReply {
  data?: {
    project: {
      mergeRequest: {
        /** `locked` while it is being merged. */
        state: "opened" | "closed" | "merged" | "locked";
        diffHeadSha: string | null;
        discussions: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: {
            id: string;
            resolved: boolean;
            opening: { nodes: { id: string; awardEmoji: { nodes: { name: string }[] } }[] };
            replies: {
              nodes: {
                system: boolean;
                body: string;
                author: { username: string; bot: boolean } | null;
              }[];
            };
          }[];
        };
      } | null;
    } | null;
  };
}
const PROGRESS: Record<Progress, string> = {
  reviewing: "eyes",
  done: "thumbsup",
  failed: "confused",
};
/** GraphQL's name for something ends in the ID that REST has for it. */
const restId = (id: string) => id.slice(id.lastIndexOf("/") + 1);

const status = (error: unknown) => (error instanceof ScmError ? error.status : undefined);
/** Tells a refusal from an answer that never came. */
async function access<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if ([401, 403, 404].includes(status(error) ?? 0)) throw new NoAccessError();
    throw error;
  }
}

/** Lists the merge requests of a group with all its subgroups, or of a single project. */
export function gitlabChanges(options: GitLabApiOptions): ListChanges {
  /** Names that turned out to be a project's, so that later looks ask for one right away. */
  const projects = new Set<string>();
  return async (name, since, signal) => {
    const query = new URLSearchParams({
      state: "all",
      scope: "all",
      order_by: "updated_at",
      sort: "asc",
      updated_after: since.toISOString(),
      per_page: String(PAGE),
    });
    const list = (kind: string) =>
      gitlabReader(options, signal).request<ListedMergeRequest[]>(
        "could not list merge requests",
        "GET",
        `/${kind}/${encodeURIComponent(name)}/merge_requests?${query.toString()}`,
      );
    const known = projects.has(name);
    const changed = await access(
      list(known ? "projects" : "groups").catch(async (error: unknown) => {
        if (status(error) !== 404) throw error;
        const found = await list(known ? "groups" : "projects");
        if (known) projects.delete(name);
        else projects.add(name);
        return found;
      }),
    );
    return {
      // The next change can be of the same moment as the last one, which is then listed again.
      next:
        changed.length < PAGE
          ? null
          : new Date(Math.max(Date.parse(changed.at(-1)!.updated_at), since.getTime() + 1)),
      requests: changed.flatMap((mr) =>
        mr.sha && mr.state !== "locked"
          ? [
              {
                projectId: String(mr.project_id),
                project: mr.references.full.slice(0, mr.references.full.lastIndexOf("!")),
                number: mr.iid,
                url: mr.web_url,
                author: mr.author?.username ?? null,
                createdAt: mr.created_at,
                headSha: mr.sha,
                open: mr.state === "opened",
                draft: mr.draft ?? false,
                // Only people of the instance can fork here.
                outside: false,
              },
            ]
          : [],
      ),
    };
  };
}

/** A project's merge requests, as the token's account reviews them. */
export function gitlabHost(options: GitLabApiOptions, slug: string): ReviewHost {
  const path = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const root = `/projects/${encodeURIComponent(path)}/merge_requests`;
  const instance = options.url.replace(/\/+$/, "");
  const get = <T>(route: string, signal: AbortSignal) =>
    access(
      gitlabReader(options, signal).request<T>("could not read the change", "GET", root + route),
    );
  /** GitLab adds a version of the change for each push, shortly after it. */
  const newestVersion = async (number: number, signal: AbortSignal) => {
    const [newest] = await get<GitLabVersion[]>(`/${number}/versions?per_page=1`, signal);
    return newest;
  };
  const send = <T>(signal: AbortSignal, method: string, route: string, body: object) =>
    access(
      gitlabReader(options, signal).request<T>("could not review", method, root + route, {
        ...body,
      }),
    );
  /** GitLab refuses what it cannot place or accept with one of these. */
  const refused = (error: unknown) => {
    if (![400, 409, 422].includes(status(error) ?? 0)) throw error;
    return "rejected" as const;
  };
  return {
    provider: "gitlab",
    async pushedAt(number, head, signal) {
      const latest = await newestVersion(number, signal);
      return latest?.head_commit_sha === head ? new Date(latest.created_at) : null;
    },
    read: (number, signal) =>
      access(readGitLabActivity(options, slug, number, signal, { checks: false })),
    async diff(number, head, signal) {
      const latest = await newestVersion(number, signal);
      if (latest?.head_commit_sha !== head || !latest.base_commit_sha) return null;
      const version = await get<GitLabVersion & { diffs: GitLabChange[] }>(
        `/${number}/versions/${latest.id}`,
        signal,
      );
      return {
        base: version.base_commit_sha,
        start: version.start_commit_sha,
        head,
        ...gitlabChangedFiles(version.diffs, version),
      };
    },
    async comment(number, at, body, signal) {
      try {
        const { id, notes } = await send<Discussion>(signal, "POST", `/${number}/discussions`, {
          body,
          ...(at && { position: position(at) }),
        });
        const note = notes[0] ? "#note_" + notes[0].id : "";
        return { thread: id, url: `${instance}/${path}/-/merge_requests/${number}${note}` };
      } catch (error) {
        return refused(error);
      }
    },
    async resolve(number, thread, signal) {
      const route = `/${number}/discussions/${encodeURIComponent(thread)}`;
      try {
        await send(signal, "PUT", route, { resolved: true });
        return true;
      } catch (error) {
        // Only its author, the request's author and developers may, or the thread is gone.
        if (!(error instanceof NoAccessError)) refused(error);
        return false;
      }
    },
    async summarize(number, note, body, signal) {
      try {
        if (note) {
          const route = `/${number}/notes/${encodeURIComponent(note)}`;
          const updated = await send(signal, "PUT", route, { body }).catch((error: unknown) => {
            // Someone deleted it, or another account wrote it.
            if (error instanceof NoAccessError) return null;
            throw error;
          });
          if (updated) return note;
        }
        const { id } = await send<{ id: number }>(signal, "POST", `/${number}/notes`, { body });
        return String(id);
      } catch (error) {
        refused(error);
        return null;
      }
    },
    async feedback(number, signal) {
      const comments: CommentFeedback[] = [];
      let after: string | null = null;
      for (;;) {
        const reply: FeedbackReply = await access(
          gitlabReader(options, signal).request<FeedbackReply>(
            "could not read reactions",
            "POST",
            "/graphql",
            { query: FEEDBACK, variables: { project: path, number: String(number), after } },
          ),
        );
        if (!reply.data) throw new ScmError("GitLab could not read reactions.");
        const request = reply.data.project?.mergeRequest;
        if (!request) return null;
        const { state, diffHeadSha, discussions } = request;
        for (const { id, resolved, opening, replies } of discussions.nodes) {
          const [note] = opening.nodes;
          if (note)
            comments.push({
              thread: restId(id),
              note: restId(note.id),
              resolved,
              reactions: note.awardEmoji.nodes.map(({ name }) => name),
              replies: replies.nodes
                .slice(1)
                .filter(({ system, author }) => !system && !author?.bot)
                .map(({ author, body }) => ({ author: author?.username ?? null, body })),
            });
        }
        if (discussions.pageInfo.hasNextPage) after = discussions.pageInfo.endCursor;
        else
          return {
            ended: state === "merged" || state === "closed" ? state : null,
            headSha: diffHeadSha,
            comments,
          };
      }
    },
    async reactions(number, signal) {
      const route = `/${number}/award_emoji`;
      const [me, given] = await Promise.all([
        access(
          gitlabReader(options, signal).request<{ id: number }>(
            "could not read the account",
            "GET",
            "/user",
          ),
        ),
        get<{ id: number; name: string; user: { id: number } }[]>(
          `${route}?per_page=${PAGE}`,
          signal,
        ),
      ]);
      const own = (progress: Progress) =>
        given.find(({ name, user }) => name === PROGRESS[progress] && user.id === me.id);
      return {
        own: (Object.keys(PROGRESS) as Progress[]).filter(own),
        add: (progress) => send(signal, "POST", route, { name: PROGRESS[progress] }),
        remove: (progress) => send(signal, "DELETE", `${route}/${own(progress)?.id}`, {}),
      };
    },
  };
}
