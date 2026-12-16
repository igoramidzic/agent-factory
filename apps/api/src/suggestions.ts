import {
  TERMINAL_STATUSES,
  pendingFeedback,
  type ListSuggestionsResponse,
  type PipelineStore,
  type Repo,
  type ReviewTask,
  type ReviewTaskStore,
  type StartSuggestionRequest,
  type SuggestionDismissal,
  type SuggestionDto,
  type Task,
} from "@af/core";
import {
  projectPath,
  ScmError,
  type AuthoredMergeRequest,
  type GitLabDirectory,
} from "@af/scm-gitlab";
import { HttpError } from "./errors";
import type { GitLabConnect } from "./gitlab";

export interface Suggestions {
  list(userId: string): Promise<ListSuggestionsResponse>;
  start(userId: string, request: StartSuggestionRequest, limit?: number): Promise<Task>;
  setDismissed(userId: string, input: SuggestionDismissal): Promise<void>;
}

interface Options {
  store: ReviewTaskStore & Pick<PipelineStore, "listReposForUser" | "getUser">;
  directoryFor: (userId: string) => Promise<GitLabDirectory | null>;
  /** A service account opens MRs for many different people. */
  shared: boolean;
  /** Only available where users can already add projects through the composer. */
  connect?: Pick<GitLabConnect, "setRepo">;
}

interface Feedback {
  noteIds: number[];
  author: string;
  excerpt: string;
}

interface Target {
  mr: AuthoredMergeRequest;
  repo: Repo | undefined;
  repoId: string;
  followUpId: string | null;
  lastNoteId: number;
}

interface Candidate {
  suggestion: SuggestionDto;
  review: { url: string; noteIds: number[] };
  repo: Repo | undefined;
}

// Share in-flight reads across tabs. Keep only short excerpts, never full discussions.
function cache<T>(ttl: number, size: number) {
  const entries = new Map<string, { expires: number; value: Promise<T> }>();
  function readThrough(key: string, refresh: boolean, read: () => Promise<T>): Promise<T> {
    const hit = entries.get(key);
    if (!refresh && hit && hit.expires > Date.now()) return hit.value;
    entries.delete(key);
    if (entries.size >= size) entries.delete(entries.keys().next().value!);
    const value = read().catch((error: unknown) => {
      if (entries.get(key)?.value === value) entries.delete(key);
      throw error;
    });
    entries.set(key, { expires: Date.now() + ttl, value });
    return value;
  }
  return {
    readThrough,
    has: (key: string) => (entries.get(key)?.expires ?? 0) > Date.now(),
  };
}

function projects(repos: Repo[], url: string) {
  const byPath = new Map<string, Repo[]>();
  for (const repo of repos) {
    if (repo.scmProvider !== "gitlab") continue;
    try {
      const path = projectPath(repo.slug, url).toLowerCase();
      const group = byPath.get(path) ?? [];
      group.push(repo);
      byPath.set(path, group);
    } catch {
      // A bad catalog entry does not prevent other repositories from matching.
    }
  }
  return byPath;
}

const unavailable = () =>
  new HttpError(502, "gitlab_unavailable", "Could not check merge request feedback on GitLab.");
const stale = () =>
  new HttpError(409, "conflict", "This suggestion is no longer available. Refresh the task list.");

/** Read only when someone visits Tasks. GitLab searches across projects by
 * author. Never enumerate the projects in a person's GitLab account. */
export function createSuggestions({ store, directoryFor, shared, connect }: Options): Suggestions {
  const authored = cache<AuthoredMergeRequest[]>(60_000, 128);
  const feedback = cache<Feedback | null>(5 * 60_000, 512);

  async function discover(userId: string, selected?: StartSuggestionRequest): Promise<Candidate[]> {
    const directory = await directoryFor(userId);
    const reviews = directory?.reviews;
    if (!directory || !reviews) return [];
    const refresh = selected !== undefined;
    const login = shared ? (await store.getUser(userId))?.scmLogins.gitlab : undefined;

    const load = (author?: string) =>
      authored.readThrough(JSON.stringify([shared ? "shared" : userId, author]), refresh, () =>
        reviews.listAuthored(author),
      );
    // On a shared token, "created by me" means the factory. Only a matching
    // task that opened the MR can attribute one of those results to this user.
    const [mine, factory] = await Promise.all([
      !shared || login ? load(login) : [],
      shared ? load() : [],
    ]).catch(() => {
      throw unavailable();
    });
    const requests = new Map([...mine, ...factory].map((mr) => [mr.url, mr]));
    if (!requests.size) return [];
    const byProject = projects(await store.listReposForUser(userId), directory.url);
    if (!byProject.size && (shared || !connect)) return [];
    const repos = new Set<string>();
    const paths = new Set<string>();
    for (const mr of requests.values()) {
      paths.add(mr.project.toLowerCase());
      for (const repo of byProject.get(mr.project.toLowerCase()) ?? []) repos.add(repo.id);
    }
    const [links, dismissed] = await Promise.all([
      store.listReviewTasks(userId, [...repos]),
      store.dismissedSuggestions(userId, [...paths]),
    ]);
    const hidden = new Map(
      dismissed.map(({ project, number, noteId }) => [`${project}!${number}`, noteId]),
    );
    const byNumber = new Map<number, ReviewTask[]>();
    for (const link of links) {
      const group = byNumber.get(link.number) ?? [];
      group.push(link);
      byNumber.set(link.number, group);
    }
    const candidates: Target[] = [];
    for (const mr of requests.values()) {
      if (selected && selected.number !== mr.number) continue;
      const matches = byProject.get(mr.project.toLowerCase()) ?? [];
      const tasks = (byNumber.get(mr.number) ?? []).filter(
        (task) =>
          matches.some((repo) => repo.id === task.repoId) && (!task.url || task.url === mr.url),
      );
      const authoredByUser = login && mr.authorLogin?.toLowerCase() === login.toLowerCase();
      if (shared && !authoredByUser && !tasks.some((task) => task.owned && task.url === mr.url))
        continue;
      if (tasks.some((task) => !TERMINAL_STATUSES.includes(task.status))) continue;
      const completed = tasks.filter((task) => task.status === "completed" && task.url === mr.url);
      const previous = completed[0];
      const repo = matches.find((entry) => entry.id === previous?.repoId) ?? matches[0];
      if (repo?.readOnly || (!repo && (!connect || shared))) continue;
      const repoId = repo?.id ?? `gitlab:${mr.project}`;
      if (selected && selected.repoId !== repoId) continue;
      const dismissedThrough = hidden.get(`${mr.project.toLowerCase()}!${mr.number}`) ?? 0;
      const lastNoteId = Math.max(dismissedThrough, ...completed.map((task) => task.lastNoteId));
      candidates.push({ mr, repo, repoId, lastNoteId, followUpId: previous?.id ?? null });
    }

    // Reuse unchanged discussions. On a later poll, a cached negative result
    // costs no GitLab calls and lets us check farther down the author's list.
    const key = ({ mr, repoId, lastNoteId }: Target) =>
      JSON.stringify([userId, login, repoId, mr.url, mr.updatedAt, lastNoteId]);
    const inspect = async (target: Target): Promise<Candidate | null> => {
      const { mr, repo, repoId, lastNoteId, followUpId } = target;
      const preview = await feedback.readThrough(key(target), refresh, async () => {
        const threads = await reviews.listThreads(mr.project, mr.number);
        const pending = pendingFeedback(threads, [mr.authorLogin, login], lastNoteId);
        const latest = pending.at(-1);
        if (!latest) return null;
        if (!repo) {
          const project = await directory.getProject(mr.project);
          if (!project?.canPush || !project.defaultBranch || project.archived) return null;
        }
        return {
          noteIds: pending.map((note) => note.id),
          author: latest.author,
          excerpt: latest.body.trim().replace(/\s+/g, " ").slice(0, 240),
        };
      });
      if (!preview) return null;
      const noteId = preview.noteIds.at(-1)!;
      return {
        repo,
        review: { url: mr.url, noteIds: preview.noteIds },
        suggestion: {
          repoId,
          project: mr.project,
          number: mr.number,
          title: mr.title,
          url: `${mr.url}#note_${noteId}`,
          noteId,
          author: preview.author,
          excerpt: preview.excerpt,
          count: preview.noteIds.length,
          followUpId,
        },
      };
    };

    if (selected) {
      const target = candidates[0];
      if (!target) return [];
      const match = await inspect(target).catch(() => {
        throw unavailable();
      });
      return match ? [match] : [];
    }
    let budget = 12;
    const recent = candidates
      .sort((a, b) => b.mr.updatedAt.localeCompare(a.mr.updatedAt))
      .filter((target) => feedback.has(key(target)) || budget-- > 0);
    const results: Candidate[] = [];
    let failures = 0;
    for (let i = 0; i < recent.length; i += 3) {
      const batch = await Promise.allSettled(recent.slice(i, i + 3).map(inspect));
      for (const item of batch) {
        if (item.status === "fulfilled") {
          if (item.value) results.push(item.value);
        } else {
          if (item.reason instanceof ScmError && item.reason.status === 429) throw unavailable();
          failures++;
        }
      }
    }
    if (failures && failures === recent.length) throw unavailable();
    return results;
  }

  return {
    setDismissed(userId, input) {
      return store.setSuggestionDismissed(userId, input);
    },
    async list(userId) {
      return { suggestions: (await discover(userId)).map((item) => item.suggestion) };
    },
    async start(userId, request, limit) {
      const [match] = await discover(userId, request);
      if (!match || match.suggestion.noteId !== request.noteId) throw stale();
      const { project, number, followUpId } = match.suggestion;
      let repo = match.repo;
      if (!repo && connect && !shared) {
        // As in the composer, only connect a new project when the person chooses it.
        await connect.setRepo(userId, project, true);
        repo = (await store.listReposForUser(userId)).find(
          (entry) => entry.scmProvider === "gitlab" && entry.slug === project,
        );
      }
      if (!repo || repo.readOnly) throw stale();
      return store.startReviewTask({
        requesterId: userId,
        repo,
        number,
        followUpId,
        review: match.review,
        title: `Address review feedback on ${project}!${number}`,
        prompt: `Address the outstanding review feedback on merge request !${number}. Check the suggestions against the code, make and test the relevant changes, and reply to each thread with what changed or why no change is needed.`,
        ...(limit !== undefined && { maxActiveTasks: limit }),
      });
    },
  };
}
