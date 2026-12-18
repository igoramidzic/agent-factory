import {
  TERMINAL_STATUSES,
  StoreError,
  type AutomationKind,
  pendingFeedback,
  type ListSuggestionsResponse,
  type PipelineStore,
  type Repo,
  type ReviewTask,
  type ReviewTaskStore,
  type StartReviewTaskInput,
  type StartSuggestionRequest,
  type SuggestionDismissal,
  type SuggestionDto,
  type SuggestionThreads,
  type SuggestionThreadsQuery,
  type Task,
} from "@af/core";
import {
  projectPath,
  ScmError,
  type AuthoredMergeRequest,
  type GitLabDirectory,
  type MergeRequestChecks,
} from "@af/scm-gitlab";
import { HttpError } from "./errors";
import type { GitLabConnect } from "./gitlab";

export interface Suggestions {
  automationKinds: ReviewTaskStore["automationKinds"];
  checkDue(limit: number | undefined, warn: () => void, localEmail?: string): Promise<void>;
  list(userId: string): Promise<ListSuggestionsResponse>;
  /** The discussions behind one comment suggestion, read from GitLab each time. */
  threads(userId: string, query: SuggestionThreadsQuery): Promise<SuggestionThreads>;
  start(userId: string, request: StartSuggestionRequest, limit?: number): Promise<Task>;
  setDismissed(userId: string, input: SuggestionDismissal): Promise<void>;
}

interface Options {
  defaultModel?: string;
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
  review: StartReviewTaskInput["review"];
  repo: Repo | undefined;
}

const kindOf = (suggestion: Pick<SuggestionDto, "kind">): AutomationKind =>
  suggestion.kind ?? "comment";
/** What blocks the merge comes first. */
const URGENCY: AutomationKind[] = ["conflict", "security", "comment"];
const revisionOf = (suggestion: SuggestionDto) =>
  "noteId" in suggestion ? String(suggestion.noteId) : suggestion.revision;

/** One task for everything chosen on a merge request, most urgent first. */
function taskBrief(needs: SuggestionDto[]) {
  const { project, number } = needs[0]!;
  const target = `${project}!${number}`;
  if (needs.length > 1) {
    const kinds = needs.map(kindOf);
    const names = kinds.map(
      (kind) =>
        ({
          conflict: "resolve merge conflicts",
          security: "fix the security check",
          comment: "address review feedback",
        })[kind],
    );
    const list = `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
    const steps = kinds.map(
      (kind) =>
        ({
          conflict:
            "Resolve the merge conflicts with its target branch, preserving the intent of both changes.",
          security:
            "Investigate the failed security check. Confirm the finding against the code and apply the smallest safe fix, including any necessary lockfile changes. Keep security checks enabled and do not suppress findings. If the evidence is insufficient, explain what is missing.",
          comment:
            "Address the outstanding review feedback. Check the suggestions against the code, make the relevant changes, and reply to each thread with what changed or why no change is needed.",
        })[kind],
    );
    return {
      title: `${list[0]!.toUpperCase()}${list.slice(1)} on ${target}`,
      prompt: [
        `Do all of the following on merge request !${number}, in one update to its existing branch:`,
        ...steps.map((step, index) => `${index + 1}. ${step}`),
        `Run the relevant tests and checks.${kinds.includes("comment") ? "" : " Leave unrelated review threads alone."}`,
      ].join("\n"),
    };
  }
  switch (needs[0]!.kind) {
    case "conflict":
      return {
        title: `Resolve merge conflicts on ${target}`,
        prompt: `Resolve the merge conflicts on merge request !${number} with its target branch. Preserve the intent of both changes, run the relevant tests and update the existing branch. Leave unrelated review threads alone.`,
      };
    case "security":
      return {
        title: `Fix the security check on ${target}`,
        prompt: `Investigate the failed security check on merge request !${number}. Confirm the finding against the code and apply the smallest safe fix, including any necessary lockfile changes. Run the relevant checks. Keep security checks enabled and do not suppress findings. If the evidence is insufficient, explain what is missing. Leave unrelated review threads alone.`,
      };
    default:
      return {
        title: `Address review feedback on ${target}`,
        prompt: `Address the outstanding review feedback on merge request !${number}. Check the suggestions against the code, make and test the relevant changes, and reply to each thread with what changed or why no change is needed.`,
      };
  }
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
    expires: (key: string) => entries.get(key)?.expires ?? 0,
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

/** Enough for any review comment a person would read on the page. */
const NOTE_LIMIT = 20_000;

const unavailable = () =>
  new HttpError(502, "gitlab_unavailable", "Could not check merge request feedback on GitLab.");
const stale = () =>
  new HttpError(409, "conflict", "This suggestion is no longer available. Refresh the task list.");

/** Search across GitLab projects by author. Never enumerate the projects in a person's GitLab account. */
export function createSuggestions({
  store,
  directoryFor,
  shared,
  connect,
  defaultModel,
}: Options): Suggestions {
  const authored = cache<AuthoredMergeRequest[]>(60_000, 128);
  const feedback = cache<Feedback | null>(5 * 60_000, 512);
  const checks = cache<MergeRequestChecks | null>(5 * 60_000, 512);
  const writable = cache<boolean>(5 * 60_000, 512);

  async function discover(
    userId: string,
    selected?: StartSuggestionRequest,
    kinds?: AutomationKind[],
    /** Starting work rechecks GitLab. Reading a suggestion already listed need not. */
    refresh = selected !== undefined,
  ): Promise<Candidate[]> {
    const automatic = kinds !== undefined;
    // One start can name several needs of the same merge request.
    const wanted = selected && [selected, ...(selected.also ?? [])];
    const readChecks = wanted
      ? wanted.some((key) => "revision" in key)
      : !kinds || kinds.some((kind) => kind !== "comment");
    const readComments = wanted
      ? wanted.some((key) => "noteId" in key)
      : !kinds || kinds.includes("comment");
    const directory = await directoryFor(userId);
    const reviews = directory?.reviews;
    if (!directory || !reviews) return [];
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
    if (!byProject.size && (automatic || shared || !connect)) return [];
    const repos = new Set<string>();
    const paths = new Set<string>();
    for (const mr of requests.values()) {
      paths.add(mr.project.toLowerCase());
      for (const repo of byProject.get(mr.project.toLowerCase()) ?? []) repos.add(repo.id);
    }
    const [links, dismissed] = await Promise.all([
      store.listReviewTasks(userId, [...repos]),
      store.dismissedSuggestions(userId, [...paths], automatic),
    ]);
    const hidden = new Map<string, number>();
    const hiddenChecks = new Set<string>();
    for (const item of dismissed) {
      const id = `${item.project}!${item.number}`;
      if ("noteId" in item) hidden.set(id, Math.max(hidden.get(id) ?? 0, item.noteId));
      else hiddenChecks.add(`${id}:${item.kind}:${item.revision}`);
    }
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
      if (repo?.readOnly || (!repo && (automatic || !connect || shared))) continue;
      const repoId = repo?.id ?? `gitlab:${mr.project}`;
      if (selected && selected.repoId !== repoId) continue;
      const dismissedThrough = hidden.get(`${mr.project.toLowerCase()}!${mr.number}`) ?? 0;
      const lastNoteId = Math.max(dismissedThrough, ...completed.map((task) => task.lastNoteId));
      candidates.push({ mr, repo, repoId, lastNoteId, followUpId: previous?.id ?? null });
    }

    // Fetch details only for authorized MRs. Pipeline state can change without a
    // new comment, and dismissing a check must not evict a discussion preview.
    const checkKey = ({ mr, repoId }: Target) =>
      JSON.stringify([
        userId,
        login,
        repoId,
        mr.url,
        mr.headSha,
        mr.baseBranch,
        mr.hasConflicts,
        mr.updatedAt,
      ]);
    const commentKey = (target: Target) => `${checkKey(target)}:${target.lastNoteId}`;
    const inspect = async (target: Target): Promise<Candidate[]> => {
      const { mr, repo, repoId, lastNoteId, followUpId } = target;
      const { project, number, title, headSha, baseBranch } = mr;
      const common = { repoId, project, number, title, followUpId };
      const id = `${project.toLowerCase()}!${number}`;
      const found: Candidate[] = [];
      if (headSha && readChecks) {
        // A list response can already establish a conflict. Only the detailed
        // MR includes its head pipeline. Don't let optional checks block comments.
        const status: MergeRequestChecks | null = await checks
          .readThrough(checkKey(target), refresh, async () =>
            reviews.inspect ? reviews.inspect(mr) : { hasConflicts: !!mr.hasConflicts },
          )
          .catch((error: unknown) => {
            if (refresh || (error instanceof ScmError && error.status === 429)) throw error;
            return { hasConflicts: !!mr.hasConflicts };
          });
        if (!status) return [];
        if (status.hasConflicts && !hiddenChecks.has(`${id}:conflict:${headSha}`)) {
          found.push({
            repo,
            review: { url: mr.url, noteIds: [], check: { kind: "conflict", headSha, baseBranch } },
            suggestion: {
              ...common,
              kind: "conflict",
              url: mr.url,
              revision: headSha,
              summary: `Conflicts with ${baseBranch}`,
            },
          });
        }
        const security = status.security;
        if (security) {
          const revision = `${security.pipelineId}:${headSha}`;
          if (!hiddenChecks.has(`${id}:security:${revision}`)) {
            found.push({
              repo,
              review: {
                url: mr.url,
                noteIds: [],
                check: { kind: "security", headSha, baseBranch, guidance: security.guidance },
              },
              suggestion: {
                ...common,
                kind: "security",
                revision,
                url: security.url,
                summary: security.summary,
              },
            });
          }
        }
      }
      if (mr.hasComments !== false && readComments) {
        const preview = await feedback
          .readThrough(commentKey(target), refresh, async () => {
            const threads = await reviews.listThreads(project, number);
            const pending = pendingFeedback(threads, [mr.authorLogin, login], lastNoteId);
            const latest = pending.at(-1);
            if (!latest) return null;
            const text = latest.body.trim();
            return {
              noteIds: pending.map((note) => note.id),
              author: latest.author,
              excerpt: text.length > 240 ? text.slice(0, 239) + "…" : text,
            };
          })
          .catch((error: unknown) => {
            if (!found.length || (error instanceof ScmError && error.status === 429)) throw error;
            return null;
          });
        if (preview) {
          const noteId = preview.noteIds.at(-1)!;
          found.push({
            repo,
            review: { url: mr.url, noteIds: preview.noteIds },
            suggestion: {
              ...common,
              kind: "comment",
              url: `${mr.url}#note_${noteId}`,
              noteId,
              author: preview.author,
              excerpt: preview.excerpt,
              count: preview.noteIds.length,
            },
          });
        }
      }
      if (found.length && !repo) {
        const canPush = await writable.readThrough(
          JSON.stringify([userId, directory.url, project]),
          refresh,
          async () => {
            const entry = await directory.getProject(project, { verifyDeveloper: true });
            return !!(entry?.canPush && entry.defaultBranch && !entry.archived);
          },
        );
        if (!canPush) return [];
      }
      return found;
    };

    if (selected) {
      const target = candidates[0];
      if (!target) return [];
      const items = await inspect(target).catch(() => {
        throw unavailable();
      });
      return items.filter(({ suggestion }) =>
        wanted!.some((key) =>
          "noteId" in key
            ? "noteId" in suggestion && suggestion.noteId === key.noteId
            : suggestion.kind === key.kind &&
              "revision" in suggestion &&
              suggestion.revision === key.revision,
        ),
      );
    }
    // Keep room for older MRs. Otherwise at a two-minute polling interval the
    // first 36 can expire before a silent pipeline failure farther down is seen.
    const now = Date.now();
    const ordered = candidates.sort(
      (a, b) =>
        Number(!!b.mr.hasConflicts) - Number(!!a.mr.hasConflicts) ||
        b.mr.updatedAt.localeCompare(a.mr.updatedAt),
    );
    const due = ordered
      .map((target) => ({
        target,
        expires: Math.min(
          readChecks && target.mr.headSha ? checks.expires(checkKey(target)) : Infinity,
          !readComments || target.mr.hasComments === false
            ? Infinity
            : feedback.expires(commentKey(target)),
        ),
      }))
      .filter(({ expires }) => expires <= now);
    // Check the first six due and the six least recently inspected from the rest.
    const remaining = due.slice(6).sort((a, b) => a.expires - b.expires);
    const skip = new Set(remaining.slice(6).map(({ target }) => target));
    const recent = ordered.filter((target) => !skip.has(target));
    const results: Candidate[] = [];
    let failures = 0;
    for (let i = 0; i < recent.length; i += 3) {
      const batch = await Promise.allSettled(recent.slice(i, i + 3).map(inspect));
      for (const item of batch) {
        if (item.status === "fulfilled") {
          results.push(...item.value);
        } else {
          if (item.reason instanceof ScmError && item.reason.status === 429) throw unavailable();
          failures++;
        }
      }
    }
    if (failures && failures === recent.length) throw unavailable();
    return results;
  }

  async function start(
    userId: string,
    request: StartSuggestionRequest,
    limit?: number,
    automatic = false,
  ) {
    const matches = await discover(
      userId,
      request,
      automatic ? [request.kind ?? "comment"] : undefined,
    );
    // Every need that was chosen must still be there: a task that quietly did less
    // than it was asked would look like it had finished the merge request.
    const wanted = new Set([request, ...(request.also ?? [])].map((key) => key.kind ?? "comment"));
    if (!matches.length || matches.length !== wanted.size) throw stale();
    matches.sort(
      (a, b) => URGENCY.indexOf(kindOf(a.suggestion)) - URGENCY.indexOf(kindOf(b.suggestion)),
    );
    const match = matches[0]!;
    const { project, number, followUpId } = match.suggestion;
    let repo = match.repo;
    if (!automatic && !repo && connect && !shared) {
      // As in the composer, only connect a new project when the person chooses it.
      await connect.setRepo(userId, project, true);
      repo = (await store.listReposForUser(userId)).find(
        (entry) => entry.scmProvider === "gitlab" && entry.slug === project,
      );
    }
    if (!repo || repo.readOnly) throw stale();
    const checks = matches.flatMap(({ review }) => (review.check ? [review.check] : []));
    const guidance = checks.find((check) => check.kind === "security")?.guidance;
    const check = checks[0] && { ...checks[0], ...(guidance && { guidance }) };
    const needs = matches.map((item) => item.suggestion);
    return store.startReviewTask({
      ...(defaultModel && { defaultModel }),
      ...(request.model && { model: request.model }),
      ...(request.effort && { effort: request.effort }),
      requesterId: userId,
      repo,
      number,
      followUpId,
      review: {
        url: match.review.url,
        noteIds: matches.flatMap(({ review }) => review.noteIds),
        ...(check && { check }),
      },
      trigger: {
        project,
        kind: kindOf(match.suggestion),
        revision: revisionOf(match.suggestion),
        automatic,
        ...(needs.length > 1 && {
          also: needs.slice(1).map((need) => ({ kind: kindOf(need), revision: revisionOf(need) })),
        }),
      },
      ...taskBrief(needs),
      ...(limit !== undefined && { maxActiveTasks: limit }),
    });
  }

  async function checkUser(userId: string, kinds: AutomationKind[], limit?: number) {
    const candidates = await discover(userId, undefined, kinds);
    // Group pending comments in one task and avoid competing updates to the same MR.
    const started = new Set<string>();
    for (const { suggestion } of candidates) {
      const target = `${suggestion.project}!${suggestion.number}`;
      if (started.has(target) || !kinds.includes(suggestion.kind ?? "comment")) continue;
      try {
        await start(userId, suggestion, limit, true);
        started.add(target);
        if (limit !== undefined && started.size >= limit) return;
      } catch (error) {
        if (error instanceof StoreError && error.code === "too_many_tasks") return;
        if (
          (error instanceof StoreError && error.code === "conflict") ||
          (error instanceof HttpError && error.status === 409)
        )
          continue;
        throw error;
      }
    }
  }

  return {
    setDismissed(userId, input) {
      return store.setSuggestionDismissed(userId, input);
    },
    async threads(userId, query) {
      const [match] = await discover(userId, query, undefined, false);
      const reviews = (await directoryFor(userId))?.reviews;
      if (!match || !reviews) throw stale();
      const { project, number } = match.suggestion;
      const all = await reviews.listThreads(project, number).catch(() => {
        throw unavailable();
      });
      const pending = new Set(match.review.noteIds);
      return {
        threads: all
          .filter((thread) => thread.notes.some((note) => pending.has(note.id)))
          .map(({ id, position, notes }) => ({
            id,
            path: position?.path ?? null,
            line: position?.line ?? null,
            notes: notes
              .filter((note) => !note.system)
              .map(({ id, author, body, createdAt }) => ({
                id,
                author,
                body: body.length > NOTE_LIMIT ? body.slice(0, NOTE_LIMIT - 1) + "…" : body,
                ...(createdAt && { createdAt }),
              })),
          })),
      };
    },
    async list(userId) {
      return { suggestions: (await discover(userId)).map((item) => item.suggestion) };
    },
    start,
    automationKinds: (userId, change) => store.automationKinds(userId, change),
    async checkDue(limit, warn, localEmail) {
      const due = await store.claimSuggestionChecks(localEmail);
      for (const { userId, kinds, isAdmin } of due) {
        await checkUser(userId, kinds, isAdmin ? undefined : limit).catch(warn);
      }
    },
  };
}
