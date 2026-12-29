import type pg from "pg";
import {
  agentMessageSchema,
  type ChangeMemoriesResult,
  type ChatProject,
  type ChatFound,
  type Checkpoint,
  type ListedTask,
  type MemoryChanges,
  messageChoiceSchema,
  type ProjectValues,
  type Repo,
  type SaveDocumentResult,
  type SaveSkill,
  type Skill,
  StoreError,
  type Task,
  type TaskEvent,
  type TaskListFilter,
  type TaskNotice,
  type UserMessage,
} from "@af/core";
import { PgAccounts } from "./accounts";
import { requestCancel } from "./cancel";
import { draftRepository, submitPublication, taskDraft, workingDraft } from "./chat-changes";
import {
  changedRepositories,
  moveConversation,
  openConversation,
  selectConversationRepository,
  setChatRepositories,
} from "./chat-repositories";
import { pushedRequests } from "./chat-requests";
import { FeedbackOnChats } from "./chat-feedback";
import { searchChats } from "./chat-search";
import { ChatShares } from "./chat-shares";
import { claimWork, executionUpdate, publicationUpdate } from "./chat-work";
import { transaction } from "./db";
import { DiscussionActions } from "./discussion-actions";
import { ChatDocuments } from "./documents";
import { savedRevision } from "./drafts";
import { executionContext } from "./executions";
import {
  claimConversation,
  conversationWaiting,
  heartbeat,
  recoverConversations,
  waitForCancel,
} from "./leases";
import { ChannelListener } from "./listener";
import { UserMemories } from "./memories";
import { actOnQueuedMessage, postMessage } from "./messages";
import { createTask } from "./new-chats";
import { findPlan } from "./plans";
import { acting, type ActingTurn, PluginActions } from "./plugin-actions";
import { deleteProject, findProject, listProjects, renameProject, saveProject } from "./projects";
import { needsPreview, publishedBranch, pushedTo } from "./publications";
import { accessibleRepo, checkSources, findRepo, findTla, reposForUser } from "./repositories";
import { askReview, reviewHistory } from "./reviews";
import { type EventRow, mapEvent, mapTask, type TaskRow } from "./rows";
import { SideChats } from "./side-chats";
import { type ProposeSkillResult, SkillDrafts } from "./skill-drafts";
import { UserSkills } from "./skills";
import {
  deliverAgentReports,
  lastRequesterMessage,
  listAgents,
  messageAgent,
  messageParent,
  sentMessages,
  spawnAgent,
  standingMessages,
} from "./subagents";
import { RequestSuggestions } from "./suggestions";
import { isTerminal, lockTask, unlocked, working } from "./tasks";
import { loadTranscript } from "./transcripts";
import { publishWork, writeConversation } from "./turns";
import { discardChatUpload, messageFiles, sweepChatUploads, uploadChatFile } from "./uploads";

/** The parameters after the connection, which the store supplies. */
type Rest<F> = F extends (db: never, ...rest: infer R) => unknown ? R : never;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Everything the service keeps, in PostgreSQL. What a feature reads and writes is in a module of
 * its own. The store gives each the pool, and its callers one object to ask.
 */
export class PgStore extends PgAccounts {
  readonly pluginActions: PluginActions;
  private readonly listener: ChannelListener;
  private readonly taskListeners = new Set<(notice: TaskNotice) => void>();
  private readonly queueListeners = new Set<() => void>();

  constructor(pool: pg.Pool) {
    super(pool);
    this.pluginActions = new PluginActions(pool);
    this.listener = new ChannelListener(
      pool,
      ["af_events", "af_queue", "af_cancel", "af_tasks"],
      () => {
        this.taskListeners.forEach((listener) => listener(null));
        // Wake-ups missed while disconnected: let queue consumers re-poll.
        this.queueListeners.forEach((listener) => listener());
      },
    );
  }

  /** Stops listening. Whoever created the pool ends it. */
  async close(): Promise<void> {
    await this.listener.close();
    this.taskListeners.clear();
    this.queueListeners.clear();
  }

  // Chats, and the tasks from before them

  createTask(...input: Rest<typeof createTask>) {
    return createTask(this.pool, ...input);
  }

  /** Replaces the provisional name during the first turn or after a chat's first answer. */
  async finishOpeningTitle(taskId: string, provisional: string, title: string): Promise<void> {
    // A short chat can finish before its title arrives. Only touch the display name.
    await this.pool.query(
      `UPDATE tasks SET title = $3, updated_at = now()
       WHERE id = $1 AND title = $2 AND state->>'turn' = '1'
         AND NOT cancel_requested AND archived_at IS NULL
         AND status IN ('queued', 'running', 'completed')`,
      [taskId, provisional, title],
    );
  }

  async getTask(taskId: string): Promise<Task | null> {
    const { rows } = await this.pool.query<TaskRow>("SELECT * FROM tasks WHERE id = $1", [taskId]);
    return rows[0] ? mapTask(rows[0]) : null;
  }

  /** Null when the task does not exist or belongs to someone else. */
  async getTaskForUser(taskId: string, userId: string): Promise<Task | null> {
    const { rows } = await this.pool.query<TaskRow>(
      "SELECT * FROM tasks WHERE id = $1 AND requester_id = $2",
      [taskId, userId],
    );
    return rows[0] ? mapTask(rows[0]) : null;
  }

  /** Newest first. */
  async listTasksForUser(userId: string, filter: TaskListFilter): Promise<ListedTask[]> {
    const values: unknown[] = [userId];
    const where = ["requester_id = $1"];
    where.push(filter.archived ? "archived_at IS NOT NULL" : "archived_at IS NULL");
    // A sub-agent is listed with its parent (listAgentsOf). The archive and a search are flat.
    if (!filter.archived && !filter.search) where.push("parent_task_id IS NULL");
    if (filter.search) {
      values.push(`%${filter.search.replace(/[\\%_]/g, "\\$&")}%`);
      const text = `ILIKE $${values.length}`;
      where.push(
        `(title ${text} OR prompt ${text} OR id::text ${text} OR EXISTS (
           SELECT 1 FROM repos r JOIN tlas t ON t.id = r.tla_id
           WHERE r.id = tasks.repo_id AND (r.slug ${text} OR t.key || '/' || r.name ${text})))`,
      );
    }
    if (filter.statuses && filter.statuses.length > 0) {
      values.push(filter.statuses);
      where.push(`status = ANY($${values.length}::text[])`);
    }
    if (filter.before) {
      values.push(filter.before);
      where.push(`created_at < $${values.length}`);
    }
    if (filter.after) {
      values.push(filter.after.createdAt, filter.after.id);
      where.push(
        `(created_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(filter.limit);
    return this.listWithNames(
      `SELECT * FROM tasks WHERE ${where.join(" AND ")}
         ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values,
    );
  }

  /**
   * Chats of this person with the text in the title, a message, an answer, the repository's name
   * or the ID, best matches first. Also archived ones and sub-agents.
   */
  async searchChats(userId: string, search: string, limit: number): Promise<ChatFound[]> {
    const found = await searchChats(this.pool, userId, search, limit);
    const tasks = new Map(
      (await this.listTasksById(found.map(({ id }) => id))).map((task) => [task.id, task]),
    );
    return found.flatMap(({ id, message }) => {
      const task = tasks.get(id);
      return task ? [{ task, ...(message && { message }) }] : [];
    });
  }

  async listTasksById(ids: string[]): Promise<ListedTask[]> {
    if (!ids.length) return [];
    return this.listWithNames("SELECT * FROM tasks WHERE id=ANY($1::uuid[])", [ids]);
  }

  /** Sub-agent rows for a page of the list. Archived ones stay in the archive. */
  async listAgentsOf(userId: string, parentIds: string[]): Promise<ListedTask[]> {
    if (!parentIds.length) return [];
    return this.listWithNames(
      `SELECT * FROM tasks WHERE requester_id=$1 AND parent_task_id=ANY($2::uuid[])
         AND archived_at IS NULL`,
      [userId, parentIds],
    );
  }

  private async listWithNames(select: string, values: unknown[]): Promise<ListedTask[]> {
    // Limit before joining names and repositories.
    const { rows } = await this.pool.query<
      TaskRow & {
        exact_time: string;
        repo_name: string | null;
        read_only: boolean;
        default_branch: string | null;
        slug: string;
        scm_provider: string;
        tla_key: string | null;
      }
    >(
      `SELECT page.*, r.name AS repo_name, r.read_only, r.default_branch, r.slug, r.scm_provider, t.key AS tla_key,
              to_char(page.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact_time
       FROM (${select}) page
       LEFT JOIN repos r ON r.id=page.repo_id
       LEFT JOIN tlas t ON t.id=COALESCE(r.tla_id,page.tla_id)
       ORDER BY page.created_at DESC,page.id DESC`,
      values,
    );
    return rows.map((row) => ({
      ...mapTask(row),
      createdAtExact: row.exact_time,
      names: {
        repo:
          row.repo_name === null
            ? null
            : {
                name: row.repo_name,
                slug: row.slug,
                scmProvider: row.scm_provider,
                ...(row.read_only && { readOnly: true }),
                ...(row.default_branch && { defaultBranch: row.default_branch }),
              },
        tla: row.tla_key,
      },
    }));
  }

  /** The last tool call of each task, while nothing has ended the turn since. */
  async listTaskActivity(ids: string[]): Promise<TaskEvent[]> {
    if (!ids.length) return [];
    const { rows } = await this.pool.query<EventRow>(
      `SELECT e.* FROM unnest($1::uuid[]) AS t(id)
       CROSS JOIN LATERAL (
         SELECT * FROM task_events WHERE task_id=t.id AND type='agent.tool'
           AND payload->>'phase' IS DISTINCT FROM 'finished'
         ORDER BY seq DESC LIMIT 1
       ) e
       WHERE NOT EXISTS (SELECT 1 FROM task_events s WHERE s.task_id=t.id AND s.seq>e.seq
         AND s.type IN ('task.completed','task.failed','task.cancelled'))
       ORDER BY e.seq`,
      [ids],
    );
    return rows.map(mapEvent);
  }

  /** Events with `seq > afterSeq`, oldest first. */
  async listEvents(taskId: string, afterSeq: number, limit: number): Promise<TaskEvent[]> {
    const { rows } = await this.pool.query<EventRow>(
      "SELECT * FROM task_events WHERE task_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
      [taskId, afterSeq, limit],
    );
    return rows.map(mapEvent);
  }

  async loadCheckpoint(taskId: string): Promise<Checkpoint | null> {
    const { rows } = await this.pool.query<{ base_sha: string; patch: string }>(
      "SELECT base_sha, patch FROM task_checkpoints WHERE task_id = $1",
      [taskId],
    );
    return rows[0] ? { baseSha: rows[0].base_sha, patch: rows[0].patch } : null;
  }

  async tokenUsage(userId: string, timeZone: string) {
    // Pipeline results carry cumulative counts. Subtract the previous result before
    // clipping the date range. Chat and review completions already count one turn.
    const { rows } = await this.pool.query<{ day: string; tokens: number }>(
      `WITH completions AS (
         SELECT e.task_id, e.seq, (e.created_at AT TIME ZONE $2)::date AS day,
                e.payload ? 'result' AS cumulative,
                (e.payload #>> '{usage,inputTokens}')::bigint +
                (e.payload #>> '{usage,outputTokens}')::bigint AS total
         FROM tasks t JOIN task_events e ON e.task_id = t.id
         WHERE t.requester_id = $1 AND e.type = 'task.completed' AND e.payload ? 'usage'
       ), turns AS (
         SELECT day, total - CASE WHEN cumulative THEN
           lag(total, 1, 0) OVER (PARTITION BY task_id, cumulative ORDER BY seq)
           ELSE 0 END AS used
         FROM completions
         UNION ALL
         SELECT (s.created_at AT TIME ZONE $2)::date, s.tokens
         FROM tasks t JOIN side_chat_turns s ON s.task_id = t.id
         WHERE t.requester_id = $1
       )
       SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(greatest(used, 0))::float8 AS tokens
       FROM turns WHERE day >= (now() AT TIME ZONE $2)::date - 181
       GROUP BY day ORDER BY day`,
      [userId, timeZone],
    );
    return rows;
  }

  /** The person's own name for a task, in any state. It keeps its place in the lists. */
  async renameTask(taskId: string, title: string): Promise<Task> {
    // Naming updated_at fires the live update trigger. Its value stays, so that a rename
    // does not count as activity.
    const { rows } = await this.pool.query<TaskRow>(
      "UPDATE tasks SET title = $2, updated_at = updated_at WHERE id = $1 RETURNING *",
      [taskId, title],
    );
    if (!rows[0]) throw new StoreError("not_found", `task ${taskId} not found`);
    return mapTask(rows[0]);
  }

  /**
   * Puts a stopped task away, or brings it back. Nothing kept for it changes. One that is still
   * working is not archived (StoreError "conflict"): it would go on out of sight.
   */
  async setArchived(taskId: string, archived: boolean): Promise<Task> {
    return transaction(this.pool, async (db) => {
      // A sub-agent is read beside its parent, so the two come back together.
      if (!archived) {
        const { rows } = await db.query<{ parent: string | null }>(
          "SELECT parent_task_id AS parent FROM tasks WHERE id=$1",
          [taskId],
        );
        const parent = rows[0]?.parent;
        // Locked before its sub-agent, as everywhere else.
        if (parent && (await lockTask(db, parent)).archived_at)
          await db.query("UPDATE tasks SET archived_at=NULL, updated_at=now() WHERE id=$1", [
            parent,
          ]);
      }
      const task = await lockTask(db, taskId);
      if (archived === (task.archived_at !== null)) return mapTask(task);
      if (archived && !isTerminal(task.status)) {
        throw new StoreError(
          "conflict",
          `task ${taskId} is still working; archive it once it has stopped`,
        );
      }
      // Sub-agents go with their parent, both ways. One can also be archived by itself.
      const agents = await db.query<TaskRow>(
        "SELECT * FROM tasks WHERE parent_task_id=$1 FOR UPDATE",
        [taskId],
      );
      if (archived && agents.rows.some((agent) => !isTerminal(agent.status)))
        throw new StoreError(
          "conflict",
          "A sub-agent of this chat is still working. Archive the chat once it has stopped.",
        );
      const { rows } = await db.query<TaskRow>(
        `UPDATE tasks SET archived_at = ${archived ? "now()" : "NULL"}, updated_at = now()
           WHERE id = $1 OR (parent_task_id = $1 AND (archived_at IS NULL) = $2) RETURNING *`,
        [taskId, archived],
      );
      return mapTask(rows.find((row) => row.id === taskId)!);
    });
  }

  /**
   * Removes a task and everything kept for it. A running one is not removed (StoreError
   * "conflict"): cancel it first. Requests and branches it opened are left as they are.
   */
  async deleteTask(taskId: string): Promise<void> {
    await transaction(this.pool, async (db) => {
      const task = await lockTask(db, taskId);
      if (task.status === "running") {
        throw new StoreError(
          "conflict",
          `task ${taskId} is running; cancel it and delete it once it has stopped`,
        );
      }
      await unlocked(db, task);
      // Sub-agents are deleted with their parent (ON DELETE CASCADE), under the same rules.
      const agents = await db.query<TaskRow>(
        "SELECT * FROM tasks WHERE parent_task_id=$1 FOR UPDATE",
        [taskId],
      );
      for (const agent of agents.rows) {
        if (agent.status === "running")
          throw new StoreError(
            "conflict",
            "A sub-agent of this chat is running. Stop it, then delete the chat.",
          );
        await unlocked(db, agent);
      }
      // Events, questions, transcripts and the checkpoint go with it (ON DELETE CASCADE).
      await db.query("DELETE FROM tasks WHERE id = $1", [taskId]);
    });
  }

  // Messages to a chat

  postMessage(...input: Rest<typeof postMessage>) {
    return postMessage(this.pool, ...input);
  }

  actOnQueuedMessage(...input: Rest<typeof actOnQueuedMessage>) {
    return actOnQueuedMessage(this.pool, ...input);
  }

  requestCancel(...input: Rest<typeof requestCancel>) {
    return requestCancel(this.pool, ...input);
  }

  /** The messages after the chat's first, oldest first. */
  async listMessages(taskId: string, afterSeq: number): Promise<UserMessage[]> {
    const { rows } = await this.pool.query<EventRow>(
      "SELECT * FROM task_events WHERE task_id = $1 AND type = 'user.message' AND seq > $2 ORDER BY seq",
      [taskId, afterSeq],
    );
    return rows.map(mapEvent).map((event) => {
      const other = agentMessageSchema.safeParse(event.payload).data;
      return {
        seq: event.seq,
        text: typeof event.payload.text === "string" ? event.payload.text : "",
        steer: event.payload.steer === true,
        ...messageChoiceSchema.safeParse(event.payload).data,
        ...(other && {
          from: other.from,
          ...(other.report && { report: other.report }),
          ...(other.note && { note: other.note }),
        }),
        createdAt: event.createdAt,
      };
    });
  }

  messageFiles(...input: Rest<typeof messageFiles>) {
    return messageFiles(this.pool, ...input);
  }

  uploadChatFile(...input: Rest<typeof uploadChatFile>) {
    return uploadChatFile(this.pool, ...input);
  }

  discardChatUpload(...input: Rest<typeof discardChatUpload>) {
    return discardChatUpload(this.pool, ...input);
  }

  sweepChatUploads(...input: Rest<typeof sweepChatUploads>) {
    return sweepChatUploads(this.pool, ...input);
  }

  // Repositories and projects

  getRepo(...input: Rest<typeof findRepo>) {
    return findRepo(this.pool, ...input);
  }

  getTla(...input: Rest<typeof findTla>) {
    return findTla(this.pool, ...input);
  }

  getAccessibleRepo(...input: Rest<typeof accessibleRepo>) {
    return accessibleRepo(this.pool, ...input);
  }

  listReposForUser(...input: Rest<typeof reposForUser>) {
    return reposForUser(this.pool, ...input);
  }

  changedRepositories(taskId: string) {
    return changedRepositories(this.pool, taskId);
  }

  setChatRepositories(...input: Rest<typeof setChatRepositories>) {
    return setChatRepositories(this.pool, ...input);
  }

  async projects(user: string) {
    return listProjects(this.pool, user);
  }

  async project(user: string, id: string) {
    return findProject(this.pool, user, id);
  }

  async saveProject(user: string, project: ProjectValues, repos: Repo[]) {
    return transaction(this.pool, async (db) => {
      await checkSources(db, user, repos);
      return saveProject(db, user, project, repos);
    });
  }

  async deleteProject(user: string, id: string, version: number) {
    await transaction(this.pool, (db) => deleteProject(db, user, { id, version }));
  }

  /** Projects by name alone, for clients that knew one as a folder of chats. */
  async chatProjects(user: string): Promise<ChatProject[]> {
    return (await listProjects(this.pool, user)).map(({ id, name }) => ({ id, name }));
  }

  async saveChatProject(user: string, project: { id?: string; name: string }) {
    const { id, name } = project.id
      ? await renameProject(this.pool, user, project.id, project.name)
      : await saveProject(
          this.pool,
          user,
          { name: project.name, profile: "auto", repositories: [] },
          [],
        );
    return { id, name };
  }

  async deleteChatProject(user: string, id: string) {
    await transaction(this.pool, (db) => deleteProject(db, user, { id }));
  }

  // A turn of a chat

  claimConversation(...input: Rest<typeof claimConversation>) {
    return claimConversation(this.pool, ...input);
  }

  conversationWaiting(...input: Rest<typeof conversationWaiting>) {
    return conversationWaiting(this.pool, ...input);
  }

  recoverConversations(...input: Rest<typeof recoverConversations>) {
    return recoverConversations(this.pool, ...input);
  }

  heartbeat(...input: Rest<typeof heartbeat>) {
    return heartbeat(this.pool, ...input);
  }

  waitForCancel(taskId: string, workerId: string, signal: AbortSignal) {
    return waitForCancel(this.pool, this.listener, taskId, workerId, signal);
  }

  openConversation(...input: Rest<typeof openConversation>) {
    return openConversation(this.pool, ...input);
  }

  selectConversationRepository(...input: Rest<typeof selectConversationRepository>) {
    return selectConversationRepository(this.pool, ...input);
  }

  moveConversation(...input: Rest<typeof moveConversation>) {
    return moveConversation(this.pool, ...input);
  }

  plan(...input: Rest<typeof findPlan>) {
    return findPlan(this.pool, ...input);
  }

  loadTranscript(...input: Rest<typeof loadTranscript>) {
    return loadTranscript(this.pool, ...input);
  }

  workingDraft(...input: Rest<typeof workingDraft>) {
    return workingDraft(this.pool, ...input);
  }

  executionContext(...input: Rest<typeof executionContext>) {
    return executionContext(this.pool, ...input);
  }

  writeConversation(...input: Rest<typeof writeConversation>) {
    return writeConversation(this.pool, ...input);
  }

  // What chats queue for the service to run

  claimWork(...input: Rest<typeof claimWork>) {
    return claimWork(this.pool, ...input);
  }

  executionUpdate(...input: Rest<typeof executionUpdate>) {
    return executionUpdate(this.pool, ...input);
  }

  publicationUpdate(...input: Rest<typeof publicationUpdate>) {
    return publicationUpdate(this.pool, ...input);
  }

  // Drafts and publications

  taskDraft(...input: Rest<typeof taskDraft>) {
    return taskDraft(this.pool, ...input);
  }

  draftRepository(...input: Rest<typeof draftRepository>) {
    return draftRepository(this.pool, ...input);
  }

  citedDraft(...input: Rest<typeof savedRevision>) {
    return savedRevision(this.pool, ...input);
  }

  submitPublication(...input: Rest<typeof submitPublication>) {
    return submitPublication(this.pool, ...input);
  }

  publishedBranch(...input: Rest<typeof publishedBranch>) {
    return publishedBranch(this.pool, ...input);
  }

  pushedTo(...input: Rest<typeof pushedTo>) {
    return pushedTo(this.pool, ...input);
  }

  publishWork(...input: Rest<typeof publishWork>) {
    return publishWork(this.pool, ...input);
  }

  /** Whether a turn that the button started ends with a preview for the requester to confirm. */
  async needsPreview(taskId: string): Promise<boolean> {
    const { rows } = await this.pool.query<TaskRow>("SELECT * FROM tasks WHERE id=$1", [taskId]);
    return !!rows[0] && needsPreview(this.pool, rows[0]);
  }

  pushedRequests(...input: Rest<typeof pushedRequests>) {
    return pushedRequests(this.pool, ...input);
  }

  // Sub-agents

  listAgents(...input: Rest<typeof listAgents>) {
    return listAgents(this.pool, ...input);
  }

  spawnAgent(...input: Rest<typeof spawnAgent>) {
    return spawnAgent(this.pool, ...input);
  }

  messageAgent(...input: Rest<typeof messageAgent>) {
    return messageAgent(this.pool, ...input);
  }

  messageParent(...input: Rest<typeof messageParent>) {
    return messageParent(this.pool, ...input);
  }

  deliverAgentReports(...input: Rest<typeof deliverAgentReports>) {
    return deliverAgentReports(this.pool, ...input);
  }

  sentMessages(...input: Rest<typeof sentMessages>) {
    return sentMessages(this.pool, ...input);
  }

  lastRequesterMessage(...input: Rest<typeof lastRequesterMessage>) {
    return lastRequesterMessage(this.pool, ...input);
  }

  standingMessages(...input: Rest<typeof standingMessages>) {
    return standingMessages(this.pool, ...input);
  }

  // What agents write for people, and what they do in their name

  get sideChats() {
    return new SideChats(this.pool);
  }

  get shares() {
    return new ChatShares(this.pool);
  }

  get feedback() {
    return new FeedbackOnChats(this.pool);
  }

  get documents() {
    return new ChatDocuments(this.pool);
  }

  /** Only the turn that holds the chat writes its documents. */
  async saveDocument(
    taskId: string,
    workerId: string,
    input: Parameters<typeof ChatDocuments.save>[2],
  ): Promise<SaveDocumentResult | { refused: "lease" }> {
    return transaction(this.pool, async (db) => {
      const task = await working(db, taskId, workerId);
      if (!task) return { refused: "lease" as const };
      return ChatDocuments.save(db, taskId, input);
    });
  }

  get memories() {
    return new UserMemories(this.pool);
  }

  /** The person changes their own memories, on the settings page. */
  async changeMemories(userId: string, changes: MemoryChanges): Promise<ChangeMemoriesResult> {
    return transaction(this.pool, (db) => UserMemories.change(db, userId, changes));
  }

  /** Only the turn that holds the chat changes its requester's memories. */
  async learnMemories(
    taskId: string,
    workerId: string,
    changes: MemoryChanges,
  ): Promise<ChangeMemoriesResult | { refused: "lease" }> {
    return transaction(this.pool, async (db) => {
      const task = await working(db, taskId, workerId);
      if (!task) return { refused: "lease" as const };
      return UserMemories.change(db, task.requester_id, changes, taskId);
    });
  }

  get skills() {
    return new UserSkills(this.pool);
  }

  async saveSkill(userId: string, skill: SaveSkill): Promise<Skill> {
    return transaction(this.pool, (db) => UserSkills.save(db, userId, skill));
  }

  get skillDrafts() {
    return new SkillDrafts(this.pool);
  }

  /** Keeps a skill the running turn wrote. `lease`: the turn is no longer this worker's. */
  async proposeSkill(
    taskId: string,
    workerId: string,
    turn: number,
    skill: Pick<Skill, "name" | "description" | "instructions">,
    changes?: Pick<Skill, "id" | "version">,
  ): Promise<ProposeSkillResult | { refused: "lease" }> {
    return transaction(this.pool, async (db) => {
      const task = await working(db, taskId, workerId);
      if (!task) return { refused: "lease" as const };
      return SkillDrafts.propose(db, { taskId, userId: task.requester_id, turn }, skill, changes);
    });
  }

  /** Saves the skill the chat's agent wrote last, as the requester was shown it. */
  async saveProposedSkill(
    turn: ActingTurn,
    id: string,
  ): Promise<"lease" | "newer" | "gone" | undefined> {
    return transaction(this.pool, async (db) => {
      const chat = await acting(db, turn);
      if ("refused" in chat) return chat.refused;
      const saved = await SkillDrafts.save(db, { ...turn, userId: chat.userId }, id);
      return saved ? undefined : "gone";
    });
  }

  /** Taken before anything is sent, so that it is never sent twice. Undefined: it is the turn's. */
  async claimPluginAction(
    turn: ActingTurn,
    id: string,
    connectionId: string,
  ): Promise<"lease" | "newer" | "gone" | undefined> {
    return transaction(this.pool, async (db) => {
      const chat = await acting(db, turn);
      if ("refused" in chat) return chat.refused;
      return (await new PluginActions(db).claim(turn, id, connectionId)) ? undefined : "gone";
    });
  }

  get suggestions() {
    return new RequestSuggestions(this.pool);
  }

  // Reviews of merge requests

  reviewHistory(...input: Rest<typeof reviewHistory>) {
    return reviewHistory(this.pool, ...input);
  }

  askReview(...input: Rest<typeof askReview>) {
    return askReview(this.pool, ...input);
  }

  get discussionActions() {
    return new DiscussionActions(this.pool);
  }

  // Notifications

  async onTaskChange(listener: (notice: TaskNotice) => void): Promise<() => Promise<void>> {
    // PostgreSQL channels are database-wide, even with a private search path.
    const { rows } = await this.pool.query<{ name: string }>("SELECT current_schema() AS name");
    const unsubscribe = await this.listener.subscribe("af_tasks", (payload) => {
      const notice = JSON.parse(payload) as NonNullable<TaskNotice> & { schema: string };
      if (
        notice.schema !== rows[0]?.name ||
        !UUID.test("reauthenticate" in notice ? notice.reauthenticate : notice.id)
      )
        return;
      listener(notice);
    });
    this.taskListeners.add(listener);
    return async () => {
      unsubscribe();
      this.taskListeners.delete(listener);
    };
  }

  async onEvent(
    listener: (notice: { taskId: string; seq: number }) => void,
  ): Promise<() => Promise<void>> {
    const unsubscribe = await this.listener.subscribe("af_events", (payload) => {
      const parsed = JSON.parse(payload) as { taskId: string; seq: number | string };
      listener({ taskId: parsed.taskId, seq: Number(parsed.seq) });
    });
    return async () => unsubscribe();
  }

  async onTaskQueued(listener: () => void): Promise<() => Promise<void>> {
    const wrapped = () => listener();
    this.queueListeners.add(wrapped);
    try {
      const unsubscribe = await this.listener.subscribe("af_queue", wrapped);
      return async () => {
        unsubscribe();
        this.queueListeners.delete(wrapped);
      };
    } catch (error) {
      this.queueListeners.delete(wrapped);
      throw error;
    }
  }
}
