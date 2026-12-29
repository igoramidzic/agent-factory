import type pg from "pg";
import {
  type DraftAction,
  draftDiff,
  parseState,
  type PublicationAction,
  type Task,
  type TaskChanges,
  validateContent,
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

/** The draft of the repository the chat works in, or of another one it holds. */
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

/** What a chat with several repositories changed in each, the one it works in first. */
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
    const { rows } = await db.query<{ repo_id: string }>(
      input.action === "prepare"
        ? "SELECT repo_id FROM private_drafts WHERE task_id=$1 AND id=$2"
        : "SELECT policy#>>'{repo,id}' AS repo_id FROM private_publications WHERE task_id=$1 AND id=$2",
      [taskId, input.action === "prepare" ? input.revision : input.id],
    );
    // The chat goes to the repository it publishes. A turn in progress keeps it where it is.
    const elsewhere = rows[0] && rows[0].repo_id !== task.repo_id;
    if (elsewhere && !isTerminal(task.status)) conflict();
    await new Publications(
      db,
      elsewhere ? await moveWork(db, task, rows[0]!.repo_id) : task,
    ).submit(input);
  });
}

/** What the next turn works from: its draft and what its other repositories hold. */
export async function workingDraft(pool: pg.Pool, task: Task) {
  const { turn, baseSha, pinnedSlug, pinnedProvider } = parseState(task.state);
  const { active, partial } = await versions(pool, { id: task.id, repo_id: task.repoId }, turn);
  const repo = task.repoId ? await accessibleRepo(pool, task.requesterId, task.repoId) : null;
  if (pinnedSlug && (repo?.slug !== pinnedSlug || repo.scmProvider !== pinnedProvider)) conflict();
  if (
    active &&
    (!repo ||
      active.requester_id !== task.requesterId ||
      active.repo_id !== repo.id ||
      active.slug !== repo.slug ||
      active.base.provider !== repo.scmProvider ||
      active.base.sha !== baseSha)
  )
    conflict();
  const draft = active ? validateContent(active.base, active) : undefined;
  const others = await Promise.all(
    (task.options.contextRepos ?? []).map(async (source) => {
      const [other, { current }] = await Promise.all([
        accessibleRepo(pool, task.requesterId, source.id),
        versions(pool, { id: task.id, repo_id: source.id }),
      ]);
      if (!other) return;
      return {
        id: source.id,
        readOnly: other.readOnly,
        ...(current?.base.sha === source.revision.sha &&
          current.files.length && { draft: validateContent(current.base, current) }),
      };
    }),
  );
  return {
    repo,
    draft,
    others: others.filter((other) => !!other),
    start: task.agent ? await inherited(pool, task.id, baseSha) : undefined,
    recovery: Boolean(partial && partial.turn !== turn),
    attempt: partial?.turn === turn,
    diff: async (which: number | null) => {
      if (!draft) return [];
      if (which === null) return draftDiff(draft.files);
      const row =
        which === 0
          ? active
          : (
              await pool.query<typeof active & object>(
                "SELECT * FROM private_drafts WHERE task_id=$1 AND repo_id=$3 AND turn=$2 AND action='edit' AND completed_at IS NOT NULL ORDER BY seq DESC LIMIT 1",
                [task.id, which, task.repoId],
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
