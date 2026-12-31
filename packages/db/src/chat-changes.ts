import type pg from "pg";
import {
  type DraftAction,
  draftDiff,
  parseState,
  type PublicationAction,
  type PublishedTo,
  type RepositoryDraft,
  type Task,
  type TaskChanges,
  validateContent,
  type WorkspaceDraft,
} from "@af/core";
import { moveWork, workingElsewhere } from "./chat-repositories";
import { type Db, transaction } from "./db";
import {
  conflict,
  draftEvent,
  ensureScope,
  inherited,
  lifecycle,
  projectDraft,
  repositoryChanges,
  savedRevision,
  versions,
} from "./drafts";
import { latest, Publications } from "./publications";
import { accessibleRepo, taskRepo } from "./repositories";
import type { TaskRow } from "./rows";
import { isTerminal, lockTask, unlocked } from "./tasks";

// What a chat changed, as its requester and its next turn see it, and what they do with it.

/** The draft of the repository the chat is recorded in, or of another one it holds. */
export async function taskDraft(
  pool: pg.Pool,
  taskId: string,
  user: string,
  headSha: string | null,
  action?: DraftAction,
  repoId?: string,
) {
  return transaction(pool, async (db) => {
    const row = await lockTask(db, taskId);
    if (row.requester_id !== user || !row.repo_id || (action && row.options.setupEnvironment))
      conflict();
    const task = repoId ? await workingElsewhere(db, row, repoId) : row;
    if (!task?.repo_id) conflict();
    const repo = ensureScope(task, await accessibleRepo(db, user, task.repo_id));
    if (action) {
      await unlocked(db, task);
      const changed = await lifecycle(db, task, repo, action);
      if (changed) {
        const { turn } = parseState(task.state);
        if (action.action !== "drop") await draftEvent(db, taskId, turn, "stale", changed.revision);
        await draftEvent(
          db,
          taskId,
          turn,
          changed.discard ? "discarded" : "restored",
          changed.revision,
        );
      }
    }
    const projection = await projectDraft(db, task, repo, headSha);
    if (projection.draft) {
      const last = (await latest(db, task))?.receipt;
      const published =
        last && (last.phase === "published" ? last : (await latest(db, task, true))?.receipt);
      if (last && !last.adopted) projection.draft.publication = last;
      if (published) {
        projection.draft.published = published;
        projection.branch = published.branch;
      }
    }
    projection.repositories = await chatChanges(db, row);
    return projection;
  });
}

/** What a chat with several repositories changed in each, the one it is recorded in first. */
async function chatChanges(db: Db, task: TaskRow): Promise<TaskChanges["repositories"]> {
  const { repo_id: repoId, options } = task;
  if (!repoId || !options.contextRepos?.length || options.setupEnvironment) return;
  const working = await taskRepo(db, task);
  if (!working) return;
  const changes = [];
  for (const { id, tla, repo, slug } of [
    { id: repoId, tla: working.tlaKey, repo: working.name, slug: working.slug },
    ...options.contextRepos,
  ]) {
    const files = await repositoryChanges(db, { id: task.id, repo_id: id });
    changes.push({
      tla,
      repo,
      slug,
      working: id === repoId,
      files: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    });
  }
  return changes;
}

/** The repository a saved draft of the chat belongs to. */
export async function draftRepository(
  db: Db,
  taskId: string,
  revision: string,
): Promise<string | null> {
  const { rows } = await db.query<{ repo_id: string }>(
    "SELECT repo_id FROM private_drafts WHERE task_id=$1 AND id=$2",
    [taskId, revision],
  );
  return rows[0]?.repo_id ?? null;
}

/** The repository a publication of the chat goes to. */
async function publicationRepository(db: Db, taskId: string, id: string): Promise<string | null> {
  const { rows } = await db.query<{ repo_id: string }>(
    "SELECT policy#>>'{repo,id}' AS repo_id FROM private_publications WHERE task_id=$1 AND id=$2",
    [taskId, id],
  );
  return rows[0]?.repo_id ?? null;
}

export async function submitPublication(
  pool: pg.Pool,
  taskId: string,
  user: string,
  input: PublicationAction,
) {
  return transaction(pool, async (db) => {
    const task = await lockTask(db, taskId);
    if (
      task.requester_id !== user ||
      task.options.workflow !== "conversation" ||
      task.options.setupEnvironment
    )
      conflict();
    const repoId =
      input.action === "prepare"
        ? await draftRepository(db, taskId, input.revision)
        : await publicationRepository(db, taskId, input.id);
    // The chat goes to the repository it publishes. A turn in progress keeps it where it is.
    const elsewhere = repoId && repoId !== task.repo_id;
    if (elsewhere && !isTerminal(task.status)) conflict();
    await new Publications(db, elsewhere ? await moveWork(db, task, repoId) : task).submit(input);
  });
}

/** What a turn works from: what the chat has in each of its repositories. */
export async function workingDraft(pool: pg.Pool, task: Task): Promise<WorkspaceDraft> {
  const { baseSha, pinnedSlug, pinnedProvider } = parseState(task.state);
  const [working, ...others] = await Promise.all([
    repositoryDraft(pool, task, { id: task.repoId, sha: baseSha }),
    ...(task.options.contextRepos ?? []).map(({ id, slug, revision: { provider, sha } }) =>
      repositoryDraft(pool, task, { id, slug, provider, sha }),
    ),
  ]);
  const { repo, foreign } = working;
  if (foreign || (pinnedSlug && (repo?.slug !== pinnedSlug || repo.scmProvider !== pinnedProvider)))
    conflict();
  // What the chat cannot open any more, it says when a turn asks for it.
  return { ...working, others: others.filter((other) => !!other.repo) };
}

const publishedTo = ({ branch, target, link }: PublishedTo): PublishedTo => ({
  branch,
  target,
  link,
});

/** `at`: the repository, and the commit that the chat has there. */
async function repositoryDraft(
  pool: pg.Pool,
  task: Task,
  at: { id: string | null; sha?: string | null | undefined; slug?: string; provider?: string },
): Promise<RepositoryDraft & { foreign: boolean }> {
  const { turn } = parseState(task.state);
  const scope = { id: task.id, repo_id: at.id };
  const [{ active, partial }, found, start, published] = await Promise.all([
    versions(pool, scope, turn),
    at.id ? accessibleRepo(pool, task.requesterId, at.id) : null,
    task.agent ? inherited(pool, scope, at.sha) : undefined,
    task.agent || !at.id ? undefined : latest(pool, scope, true),
  ]);
  const repo =
    found && at.slug && (found.slug !== at.slug || found.scmProvider !== at.provider)
      ? null
      : found;
  /** A draft on another commit, or of what was another repository then, does not fit here. */
  const foreign =
    !!active &&
    (!repo ||
      active.requester_id !== task.requesterId ||
      active.slug !== repo.slug ||
      active.base.provider !== repo.scmProvider ||
      active.base.sha !== at.sha);
  const draft = active && !foreign ? validateContent(active.base, active) : undefined;
  return {
    repo,
    foreign,
    draft,
    start,
    // Edits on top of a draft that does not fit would replace it.
    recovery: foreign || Boolean(partial && partial.turn !== turn),
    attempt: partial?.turn === turn,
    ...(published && { published: publishedTo(published.receipt) }),
    diff: async (which: number | null) => {
      if (!draft) return [];
      if (which === null) return draftDiff(draft.files);
      const row =
        which === 0
          ? active
          : (
              await pool.query<typeof active & object>(
                "SELECT * FROM private_drafts WHERE task_id=$1 AND repo_id=$3 AND turn=$2 AND action='edit' AND completed_at IS NOT NULL ORDER BY seq DESC LIMIT 1",
                [task.id, which, at.id],
              )
            ).rows[0];
      if (!row) return [];
      return draftDiff(
        validateContent(row.base, row).files,
        (await savedRevision(pool, task.id, row.parent))?.files,
      );
    },
  };
}

/** What the running turn made of a repository becomes that repository's saved draft. */
export async function saveTurnDraft(db: Db, task: TaskRow, id: string) {
  const started = Date.now();
  const { turn } = parseState(task.state);
  const repoId = await draftRepository(db, task.id, id);
  const at = repoId && (await workingElsewhere(db, task, repoId));
  if (!at) conflict();
  const { current, partial } = await versions(db, at, turn);
  if (
    !partial ||
    partial.id !== id ||
    partial.turn !== turn ||
    partial.parent !== (current?.id ?? null)
  )
    conflict();
  ensureScope(at, await taskRepo(db, at), partial);
  validateContent(partial.base, partial);
  await db.query(
    "UPDATE private_drafts SET completed_at=clock_timestamp() WHERE task_id=$1 AND id=$2 AND completed_at IS NULL",
    [task.id, partial.id],
  );
  await draftEvent(db, task.id, turn, "stale", partial.id);
  await draftEvent(db, task.id, turn, "saved", partial.id, {
    persistenceMs: Date.now() - started,
  });
}
