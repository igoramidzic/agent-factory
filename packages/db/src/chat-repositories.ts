import type pg from "pg";
import {
  type ChatSource,
  MAX_MOVES,
  type OpenedChat,
  parseState,
  type PipelineState,
  type Repo,
  type RepositoryRevision,
  repositoryRevisionSchema,
  StoreError,
  type Task,
  workIn,
} from "@af/core";
import { type Db, transaction } from "./db";
import { conflict, saveTurnDraft, versions } from "./drafts";
import { insertEvent } from "./events";
import { adoptRequest, latest } from "./publications";
import { accessibleRepo, checkSources, taskRepo } from "./repositories";
import { mapTask, type TaskRow, toJson } from "./rows";
import { isTerminal, lockTask, unlocked, working } from "./tasks";

// Which repositories a chat reads, and which of them it works in.

/** The chat's work starts from this commit, and stays on it until it publishes. */
function pin(state: PipelineState, { slug }: Repo, { ref, sha, provider }: RepositoryRevision) {
  state.baseBranch = ref;
  state.baseSha = sha;
  state.pinnedConversation = true;
  state.pinnedSlug = slug;
  state.pinnedProvider = provider;
}

async function saveScope(db: Db, task: TaskRow): Promise<TaskRow> {
  const { rows } = await db.query<TaskRow>(
    "UPDATE tasks SET tla_id=$2,repo_id=$3,state=$4,options=$5,updated_at=now() WHERE id=$1 RETURNING *",
    [task.id, task.tla_id, task.repo_id, toJson(task.state), toJson(task.options)],
  );
  return rows[0]!;
}

/** Bind the current turn without replaying the user message or releasing its lease. */
export async function selectConversationRepository(
  pool: pg.Pool,
  taskId: string,
  worker: string,
  through: number,
  primary: Repo,
  revision: RepositoryRevision,
) {
  return transaction(pool, async (db) => {
    const task = await working(db, taskId, worker);
    if (
      !task ||
      task.repo_id ||
      task.options.reviewOnly ||
      task.options.setupEnvironment ||
      task.execution_id
    )
      return;
    const state = parseState(task.state);
    if (
      !state.autoSelect ||
      state.intent !== "ask" ||
      state.attachment ||
      state.baseSha ||
      primary.scmProvider !== revision.provider
    )
      return;
    const pending = await db.query(
      "SELECT 1 FROM task_events WHERE task_id=$1 AND type='user.message' AND seq>$2 LIMIT 1",
      [taskId, through],
    );
    if (pending.rowCount) return;
    const [repo] = await checkSources(db, task.requester_id, [primary]);
    if (!repo || repo.readOnly) return;
    delete state.autoSelect;
    state.intent = "edit";
    pin(state, repo, revision);
    const options = { ...task.options, scopeVersion: (task.options.scopeVersion ?? 0) + 1 };
    const bound = { ...task, tla_id: repo.tlaId, repo_id: repo.id, state, options };
    const updated = await saveScope(db, bound);
    await insertEvent(db, taskId, "task.status", { status: "running" });
    return mapTask(updated);
  });
}

/** Gives a chat the commits its turn just read, and the request that its work goes to. */
export async function openConversation(
  pool: pg.Pool,
  taskId: string,
  worker: string,
  opened: OpenedChat,
) {
  const { revision, sources, request } = opened;
  return transaction(pool, async (db) => {
    const task = await working(db, taskId, worker);
    if (task?.repo_id !== opened.repo.id) return;
    const { opening, ...state } = parseState(task.state);
    if (!opening) return;
    const [repo] = await checkSources(db, task.requester_id, [opened.repo, ...sources]);
    pin(state, repo!, revision);
    if (request) state.request = request.work;
    const options = {
      ...task.options,
      ...(sources.length && { contextRepos: sources }),
      ...(request && { baseBranch: revision.ref }),
    };
    const updated = await saveScope(db, { ...task, state, options });
    if (request) await adoptRequest(db, { ...task, state }, repo!, request.adopt);
    await insertEvent(db, taskId, "task.status", { status: "running" });
    return mapTask(updated);
  });
}

/** The chat as it would be, working in another of its repositories. Nothing is stored. */
export async function workingElsewhere(
  db: Db,
  task: TaskRow,
  repoId: string,
): Promise<TaskRow | undefined> {
  if (repoId === task.repo_id) return task;
  const state = parseState(task.state);
  const source = task.options.contextRepos?.find(({ id }) => id === repoId);
  const left = await taskRepo(db, task);
  const target = source && (await accessibleRepo(db, task.requester_id, repoId));
  if (
    !left ||
    !target ||
    (state.pinnedSlug && state.pinnedSlug !== left.slug) ||
    target.slug !== source.slug ||
    target.tlaId !== source.tlaId ||
    target.scmProvider !== source.revision.provider
  )
    return;
  const provider = repositoryRevisionSchema.shape.provider.safeParse(left.scmProvider).data;
  const moved =
    provider &&
    workIn(
      { state, options: task.options },
      {
        id: left.id,
        tlaId: left.tlaId,
        tla: left.tlaKey,
        repo: left.name,
        slug: left.slug,
        provider,
      },
      repoId,
    );
  return (
    moved && {
      ...task,
      repo_id: target.id,
      tla_id: target.tlaId,
      state: moved.state,
      options: moved.options,
    }
  );
}

/** Make another of the chat's repositories the one it works in. The caller holds its row. */
export async function moveWork(db: Db, task: TaskRow, repoId: string): Promise<TaskRow> {
  if (repoId === task.repo_id) return task;
  // An unfinished edit is resumed or dropped where it was made.
  const { partial } = await versions(db, task);
  const moved = await workingElsewhere(db, task, repoId);
  if (partial || !moved || task.options.setupEnvironment || task.options.reviewOnly) conflict();
  await unlocked(db, task);
  return saveScope(db, moved);
}

/**
 * Move a running turn's work to another of the chat's repositories, on the same lease. What
 * it edited so far is saved first, so each repository keeps a draft of its own.
 */
export async function moveConversation(
  pool: pg.Pool,
  taskId: string,
  worker: string,
  repoId: string,
  saveDraft?: string,
): Promise<Task | "limit" | undefined> {
  try {
    return await transaction(pool, async (db) => {
      const task = await working(db, taskId, worker);
      if (!task || task.execution_id || task.parent_task_id) return;
      const state = parseState(task.state);
      if (
        (state.intent && state.intent !== "edit") ||
        state.publicationRevision ||
        state.reviewFix?.turn === state.turn
      )
        return;
      const count = state.moves?.turn === state.turn ? state.moves.count : 0;
      if (count >= MAX_MOVES) return "limit";
      if ((await accessibleRepo(db, task.requester_id, repoId))?.readOnly !== false) return;
      if (saveDraft) await saveTurnDraft(db, task, saveDraft);
      return mapTask(
        await moveWork(
          db,
          { ...task, state: { ...state, moves: { turn: state.turn, count: count + 1 } } },
          repoId,
        ),
      );
    });
  } catch (error) {
    // The work stays where it is, with its edits as they were.
    if (error instanceof StoreError) return;
    throw error;
  }
}

/** The repositories a chat changed or published something in, by ID. Each keeps its branch. */
export async function changedRepositories(db: Db, taskId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT repo_id::text AS id FROM private_drafts WHERE task_id=$1
     UNION SELECT policy#>>'{repo,id}' FROM private_publications WHERE task_id=$1`,
    [taskId],
  );
  return rows.map(({ id }) => id);
}

/** Another commit under a draft or an open request would make its changes mean something else. */
async function checkSwitch(db: Db, task: TaskRow, repo: { id: string; name: string }) {
  const at = { id: task.id, repo_id: repo.id };
  const { current, partial } = await versions(db, at);
  if (
    current ||
    partial ||
    task.parent_task_id ||
    parseState(task.state).request ||
    (await latest(db, at))
  )
    throw new StoreError(
      "conflict",
      `This chat already has work in ${repo.name}, so it stays on its branch. Start a new chat to work from another one.`,
    );
}

/** With a `revision` of the repository it works in, the chat moves to that branch. */
export async function setChatRepositories(
  pool: pg.Pool,
  user: string,
  id: string,
  {
    version,
    primary,
    contextRepos,
    revision,
    expectedTurn,
  }: {
    /** Of the chat's repositories, as the requester saw them. */
    version: number;
    primary: Repo;
    contextRepos: ChatSource[];
    revision?: RepositoryRevision | undefined;
    expectedTurn?: number | undefined;
  },
) {
  return transaction(pool, async (db) => {
    const task = await lockTask(db, id);
    if (
      task.requester_id !== user ||
      task.options.workflow !== "conversation" ||
      task.options.reviewOnly
    )
      throw new StoreError("not_found", "No such chat.");
    if (task.options.setupEnvironment) conflict();
    await unlocked(db, task);
    if (
      !isTerminal(task.status) ||
      task.execution_id ||
      (task.options.scopeVersion ?? 0) !== version
    )
      throw new StoreError(
        "conflict",
        "Wait for the chat to finish and review the latest repositories.",
      );
    if (task.repo_id ? task.repo_id !== primary.id : !revision)
      throw new StoreError("conflict", "The working repository cannot change.");
    await checkSources(db, user, [primary, ...contextRepos]);
    const state = parseState(task.state);
    const switched: { repository: string; from: string | null; to: string }[] = [];
    if (task.repo_id && revision) {
      await checkSwitch(db, task, primary);
      const from = state.baseBranch ?? task.options.baseBranch ?? primary.defaultBranch;
      switched.push({ repository: primary.name, from: from || null, to: revision.ref });
    }
    for (const { id, repo, revision } of contextRepos) {
      const from = task.options.contextRepos?.find((held) => held.id === id)?.revision.ref;
      if (!from || from === revision.ref) continue;
      await checkSwitch(db, task, { id, name: repo });
      switched.push({ repository: repo, from, to: revision.ref });
    }
    // One that comes back returns to the commit its draft was made on.
    const pinned = await Promise.all(
      contextRepos.map(async (source) => {
        const { current } = await versions(db, { id, repo_id: source.id });
        return current?.slug === source.slug ? { ...source, revision: current.base } : source;
      }),
    );
    if (expectedTurn !== undefined && state.turn !== expectedTurn)
      throw new StoreError("conflict", "The chat changed. Review the latest request.");
    if (revision) pin(state, primary, revision);
    // These were read just now. Only a request is still to be opened.
    if (state.opening && state.request) state.opening.sources = [];
    else delete state.opening;
    const options = {
      ...task.options,
      scopeVersion: version + 1,
      contextRepos: pinned,
      ...(task.repo_id && revision && { baseBranch: revision.ref }),
    };
    const chosen = { ...task, tla_id: primary.tlaId, repo_id: primary.id, state, options };
    const saved = await saveScope(db, chosen);
    for (const one of switched)
      if (one.from !== one.to) await insertEvent(db, id, "branch.switched", one);
    return mapTask(saved);
  });
}
