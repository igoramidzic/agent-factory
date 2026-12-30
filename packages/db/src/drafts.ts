import { randomUUID } from "node:crypto";
import {
  content,
  type Draft,
  type DraftAction,
  type DraftContent,
  draftDiff,
  type DraftEvent,
  type DraftRevision,
  parseState,
  type Repo,
  type RepositoryRevision,
  StoreError,
  type TaskChanges,
  validateContent,
} from "@af/core";
import type { Db } from "./db";
import { insertEvent } from "./events";
import type { ExecutionRow, TaskRow } from "./rows";
import { isTerminal } from "./tasks";

interface Row extends DraftContent {
  parent: string | null;
  turn: number;
  action: string;
  created_at: Date;
  completed_at: Date | null;
  base: RepositoryRevision;
  slug: string;
  requester_id: string;
  repo_id: string;
}
function metadata(row: Row): DraftRevision {
  const { id, parent, turn, action, digest } = row;
  return {
    id,
    parent,
    turn,
    action,
    digest,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}
export function conflict(): never {
  throw new StoreError("conflict", "The draft or repository changed. Refresh before continuing.");
}

/** A chat keeps one draft for each repository it worked in. This names one of them. */
export type DraftScope = Pick<TaskRow, "id" | "repo_id">;

export async function versions(db: Db, { id, repo_id }: DraftScope, turn?: number) {
  const { rows } = await db.query<Row>(
    `SELECT * FROM private_drafts WHERE task_id=$1 AND repo_id=$2 AND (completed_at IS NULL OR id=(
 SELECT id FROM private_drafts WHERE task_id=$1 AND repo_id=$2 AND completed_at IS NOT NULL ORDER BY seq DESC LIMIT 1))`,
    [id, repo_id],
  );
  const current = rows.find((r) => r.completed_at);
  const partial = rows.find((r) => !r.completed_at);
  const active = partial?.turn === turn && partial ? partial : current;
  return { current, partial, active };
}

export async function savedRevision(db: Db, taskId: string, id: string | null) {
  if (!id) return;
  const row = (
    await db.query<Row>(
      "SELECT * FROM private_drafts WHERE task_id=$1 AND id=$2 AND completed_at IS NOT NULL",
      [taskId, id],
    )
  ).rows[0];
  if (!row) conflict();
  return validateContent(row.base, row);
}

/** Whether both name the same edits, or neither names any. */
export function sameDraft(a: DraftIdentity | undefined, b: DraftIdentity | undefined) {
  return a?.id === b?.id && a?.digest === b?.digest;
}
interface DraftIdentity {
  id?: string | null | undefined;
  digest?: string | null | undefined;
}

/** Keeps these files as the next complete draft of a repository, on this commit. */
export async function addDraft(
  db: Db,
  task: Pick<TaskRow, "id" | "requester_id" | "state">,
  at: Pick<Row, "repo_id" | "slug" | "base">,
  action: DraftAction["action"] | typeof INHERITED | "published",
  files: DraftContent["files"],
  parent: string | null = null,
) {
  const draft = content(at.base, randomUUID(), files);
  await db.query(
    `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,parent,turn,action,digest,files,completed_at)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp())`,
    [
      draft.id,
      task.id,
      task.requester_id,
      at.repo_id,
      at.slug,
      at.base,
      parent,
      parseState(task.state).turn,
      action,
      draft.digest,
      JSON.stringify(draft.files),
    ],
  );
  return draft.id;
}

/** What a sub-agent's draft held when it started: the draft of the chat that started it. */
const INHERITED = "inherited";

/**
 * Give a new sub-agent the drafts its parent has now, unfinished edits of the running turn
 * included. The caller holds the parent's row, so no edit lands in between.
 */
export async function inherit(db: Db, parent: TaskRow, agent: TaskRow) {
  const { turn } = parseState(parent.state);
  const commits = [
    { id: agent.repo_id, sha: parseState(agent.state).baseSha },
    ...(agent.options.contextRepos ?? []).map(({ id, revision }) => ({ id, sha: revision.sha })),
  ];
  for (const { id, sha } of commits) {
    const { active } = await versions(db, { id: parent.id, repo_id: id }, turn);
    if (!active?.files.length || active.base.sha !== sha) continue;
    await addDraft(db, agent, active, INHERITED, validateContent(active.base, active).files);
  }
}

/** The draft a sub-agent started from in a repository, on the commit it started from. */
export async function inherited(
  db: Db,
  { id, repo_id }: DraftScope,
  sha: string | null | undefined,
) {
  const row = (
    await db.query<Row>(
      "SELECT * FROM private_drafts WHERE task_id=$1 AND repo_id=$2 AND action=$3 AND base->>'sha'=$4",
      [id, repo_id, INHERITED, sha ?? null],
    )
  ).rows[0];
  return row && validateContent(row.base, row);
}

/**
 * What the running turn made of a repository so far. False: edits of an earlier turn still wait
 * there to be resumed or dropped, and nothing can be put on top of them.
 */
export async function saveCheckpoint(
  db: Db,
  row: Pick<ExecutionRow, "task_id" | "requester_id" | "turn">,
  at: {
    repository: string;
    slug: string;
    revision: RepositoryRevision;
    /** The draft that it was made from. */
    from: DraftIdentity | undefined;
  },
  draft: DraftContent,
): Promise<boolean> {
  const { current, active, partial } = await versions(
    db,
    { id: row.task_id, repo_id: at.repository },
    row.turn,
  );
  if (!sameDraft(active, at.from)) conflict();
  if (partial && partial.turn !== row.turn) return false;
  const data = validateContent(at.revision, draft);
  await db.query(
    `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,parent,turn,action,digest,files)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'edit',$9,$10)
 ON CONFLICT(task_id, repo_id) WHERE completed_at IS NULL DO UPDATE SET id=excluded.id,digest=excluded.digest,files=excluded.files`,
    [
      data.id,
      row.task_id,
      row.requester_id,
      at.repository,
      at.slug,
      at.revision,
      current?.id ?? null,
      row.turn,
      data.digest,
      JSON.stringify(data.files),
    ],
  );
  return true;
}

export function ensureScope(task: TaskRow, repo: Repo | null, record?: Row) {
  const state = parseState(task.state);
  if (
    !repo ||
    task.options.workflow !== "conversation" ||
    repo.tlaId !== task.tla_id ||
    (state.pinnedSlug &&
      (state.pinnedSlug !== repo.slug || state.pinnedProvider !== repo.scmProvider)) ||
    (record &&
      (record.requester_id !== task.requester_id ||
        record.repo_id !== repo.id ||
        record.slug !== repo.slug ||
        record.base.provider !== repo.scmProvider ||
        record.base.sha !== state.baseSha ||
        record.base.ref !== state.baseBranch))
  )
    conflict();
  return repo;
}

export async function lifecycle(db: Db, task: TaskRow, repo: Repo, action: DraftAction) {
  const id = task.id;
  const receipt = await db.query<{ same: boolean }>(
    "SELECT input=$3::jsonb AS same FROM draft_actions WHERE task_id=$1 AND request_id=$2",
    [id, action.requestId, action],
  );
  if (receipt.rows[0]) {
    if (!receipt.rows[0].same) conflict();
    return;
  }
  const { current, partial } = await versions(db, task);
  const latest = partial ?? current;
  if (
    !latest ||
    !isTerminal(task.status) ||
    action.expectedRevision !== (current?.id ?? null) ||
    action.expectedPartial !== (partial?.id ?? null) ||
    Boolean(partial) !== ["resume", "drop"].includes(action.action) ||
    (action.action === "restore") !== Boolean(action.target)
  )
    conflict();
  ensureScope(task, repo, latest);
  // Taking away what a sub-agent started from would read as its own removal of that work.
  if (!partial && latest.action === INHERITED) conflict();
  await db.query("INSERT INTO draft_actions VALUES($1,$2,$3)", [id, action.requestId, action]);
  if (partial)
    await db.query("DELETE FROM private_drafts WHERE id=$1 AND task_id=$2", [partial.id, id]);
  if (action.action === "drop") return { revision: current?.id ?? null, discard: true };
  if (
    action.target &&
    !(
      await db.query("SELECT 1 FROM private_drafts WHERE task_id=$1 AND id=$2 AND base=$3::jsonb", [
        id,
        action.target,
        latest.base,
      ])
    ).rowCount
  )
    conflict();
  const source = partial
    ? validateContent(partial.base, partial)
    : action.action === "discard"
      ? await inherited(db, task, latest.base.sha)
      : await savedRevision(
          db,
          id,
          action.target ?? (action.action === "undo" ? current!.parent : null),
        );
  const revision = await addDraft(
    db,
    task,
    latest,
    action.action,
    source?.files ?? [],
    current?.id,
  );
  return { revision, discard: action.action === "discard" };
}

export async function draftChecks(
  db: Db,
  task: TaskRow,
  baseSha: string | null | undefined,
  saved: DraftContent | undefined,
): Promise<Draft["checks"]> {
  // One that started in the folder that all repositories share counts for each of them.
  const { rows } = await db.query<ExecutionRow>(
    `SELECT * FROM conversation_executions WHERE task_id=$1 AND completed_at IS NOT NULL
     AND NOT checkpoint?'edit' AND CASE WHEN checkpoint#>>'{place,folder}'=''
       THEN checkpoint#>'{place,repositories}' @> jsonb_build_array(jsonb_build_object('id',$2::uuid))
       ELSE repo_id=$2::uuid END ORDER BY created_at DESC LIMIT 32`,
    [task.id, task.repo_id],
  );
  return rows.map((r) => {
    const { baseline, place, draftRevision, digest } = r.checkpoint;
    const all = place && !place.folder && place.repositories;
    const ran = all
      ? all.find(({ id }) => id === task.repo_id)?.draft
      : { id: draftRevision, digest };
    return {
      id: r.id,
      turn: r.turn,
      sha: r.repo_id === task.repo_id ? r.revision.sha : (baseSha ?? r.revision.sha),
      baseline,
      revision: baseline ? null : (ran?.id ?? null),
      digest: baseline ? null : (ran?.digest ?? null),
      current:
        !baseline &&
        // A draft belongs to one commit. Without any, only the commit tells.
        (r.repo_id === task.repo_id ? r.revision.sha === baseSha : !!saved) &&
        sameDraft(ran, saved),
      operation: r.operation,
      result: r.result,
    };
  });
}

// Each push starts a fresh draft. Compare the first known content of each path
// with its final content, including any edits since the last push.
async function allChanges(db: Db, { id, repo_id }: DraftScope, saved?: DraftContent) {
  const { rows } = await db.query<Row>(
    `SELECT d.* FROM private_publications p
     JOIN private_drafts d ON d.task_id=p.task_id AND d.id=(p.receipt->>'revision')::uuid
     WHERE p.task_id=$1 AND d.repo_id=$2 AND p.receipt->>'phase'='published'
     ORDER BY p.seq`,
    [id, repo_id],
  );
  const files = new Map<string, DraftContent["files"][number]>();
  function apply(revision: DraftContent) {
    for (const file of revision.files) {
      const original = files.get(file.path);
      files.set(file.path, original ? { ...file, before: original.before } : file);
    }
  }
  for (const row of rows) apply(validateContent(row.base, row));
  if (saved) apply(saved);
  return draftDiff([...files.values()]);
}

export async function projectDraft(
  db: Db,
  task: TaskRow,
  repo: Repo,
  headSha: string | null,
): Promise<TaskChanges> {
  const { baseSha, baseBranch, turn } = parseState(task.state);
  const { current, partial } = await versions(db, task);
  const last = partial ?? current;
  const result: TaskChanges = { branch: null, baseSha, baseBranch, files: [] };
  // What a sub-agent only started from is the main chat's work, shown and published there.
  if (!last || last.action === INHERITED) return result;
  ensureScope(task, repo, last);
  const saved = current ? validateContent(current.base, current) : undefined;
  const parent = current && (await savedRevision(db, task.id, current.parent));
  result.files = draftDiff(saved?.files ?? []);
  const history = await db.query<Row>(
    "SELECT id,parent,turn,action,digest,created_at,completed_at,base FROM private_drafts WHERE task_id=$1 AND repo_id=$2 AND completed_at IS NOT NULL ORDER BY seq DESC",
    [task.id, task.repo_id],
  );
  const checks = await draftChecks(db, task, baseSha, saved);
  const show = partial && (partial.turn !== turn || isTerminal(task.status));
  // Unfinished edits, in flight or interrupted, are visible but cannot be published or restored.
  const preview = partial ? validateContent(partial.base, partial) : undefined;
  const published = history.rows.some((r) => r.action === "published");
  result.draft = {
    editable: true,
    ...(repo.readOnly && { readOnly: true as const }),
    id: task.id,
    base: last.base,
    headSha,
    current: current ? metadata(current) : null,
    history: history.rows.map((r) => ({
      ...metadata(r),
      ...(r.base.sha !== baseSha && { historical: true }),
    })),
    allChanges: published
      ? await allChanges(db, task, preview ?? saved)
      : preview && draftDiff(preview.files),
    latest: draftDiff(saved?.files ?? [], parent?.files),
    partial:
      show && preview
        ? {
            revision: metadata(partial),
            files: draftDiff(preview.files, saved?.files),
          }
        : null,
    checks,
  };
  return result;
}

/** Everything the chat changed in one repository, unfinished and published edits included. */
export async function repositoryChanges(db: Db, scope: DraftScope) {
  const { current, partial } = await versions(db, scope);
  const last = partial ?? current;
  if (!last || last.action === INHERITED) return [];
  return allChanges(db, scope, validateContent(last.base, last));
}

/** Tells the chat what became of a draft in this turn. */
export async function draftEvent(
  db: Db,
  taskId: string,
  turn: number,
  phase: DraftEvent["phase"],
  revision: string | null,
  extra: Partial<DraftEvent> = {},
) {
  await insertEvent(db, taskId, "draft", {
    ...extra,
    turn,
    messageId: "answer-" + turn,
    phase,
    revision,
  });
}

/** Says which edits nobody finished, in any of the chat's repositories. */
export async function interruptedDraft(db: Db, taskId: string) {
  const { rows } = await db.query<{ id: string; turn: number }>(
    "SELECT id,turn FROM private_drafts WHERE task_id=$1 AND completed_at IS NULL ORDER BY seq",
    [taskId],
  );
  for (const { id, turn } of rows) await draftEvent(db, taskId, turn, "partial", id);
}
