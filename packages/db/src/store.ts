import {
  agentMessageSchema,
  subagentLimits,
  type ChatFile,
  type PublicationOffer,
  type QueuedMessageAction,
} from "@af/core/api-contract";
import { PluginActions, saveProposals, type ActingTurn } from "./plugin-actions";
import { SideChats } from "./side-chats";
import { ChatDocuments } from "./documents";
import { ChatShares } from "./chat-shares";
import { UserMemories } from "./memories";
import { RequestSuggestions, takeSuggestion } from "./suggestions";
import { pushedRequests } from "./chat-requests";
import { UserSkills } from "./skills";
import { SkillDrafts, type ProposeSkillResult } from "./skill-drafts";
import {
  deleteProject,
  environmentLaunches,
  findProject,
  launchProject,
  listProjects,
  renameProject,
  saveProject,
} from "./projects";
import { DiscussionActions } from "./discussion-actions";
import { reviewHistory, reviewTask, reviewTurn, type ReviewRow, type ReviewScope } from "./reviews";
import { closeWith, proposalOffer, proposalText, type Proposed } from "@af/core";
import type {
  ChangeMemoriesResult,
  MemoryChanges,
  SaveSkill,
  Skill,
  PipelineState,
  ReviewQuestion,
  ReviewAnswer,
  SaveDocumentResult,
} from "@af/core";
import {
  adoptRequest,
  Publications,
  latest,
  needsPreview,
  pushedTo,
  pushOf,
  unlocked,
  type PausedTurn,
} from "./publications";
import { type PublicationAction, type PublicationUpdate, type PublicationClaim } from "@af/core";
import {
  checkpoint as checkpointDraft,
  conflict,
  ensureScope,
  inherit,
  inherited,
  lifecycle,
  projectDraft,
  repositoryChanges,
  revision as savedRevision,
  versions,
  type DraftScope,
} from "./drafts";
import {
  type DraftAction,
  type DraftEvent,
  validateContent,
  draftDiff,
  editSchema,
  turnFailureMessage,
  agentMessageText,
  MAIN_AGENT,
  sentRecord,
  type SentMessage,
  type Effort,
} from "@af/core";
import { createHash, randomUUID } from "node:crypto";
import {
  StoreError,
  chatFileProblem,
  type ChatAttachment,
  type BoxLimits,
  type ExecutionCheckpoint,
  type JiraProposals,
  type OpenedChat,
  type RequestReplies,
  type ExecutionRequest,
  type ExecutionResult,
  type ExecutionReceipt,
  type ExecutionUpdate,
  type WorkClaim,
  type ExecutionClaim,
  executionUpdateSchema,
  sanitizeExecutionText,
  checklistSchema,
  commandSchema,
  initialState,
  parseState,
  recoveredClarification,
  repositoryRevisionSchema,
  MAX_MOVES,
  workIn,
  type TaskChanges,
  TERMINAL_STATUSES,
  type CatalogTla,
  type Checkpoint,
  type TranscriptKey,
  type AccountStore,
  type DirectoryStore,
  type Heartbeat,
  type InputAnswer,
  type InputKind,
  type InputRequest,
  type McpToken,
  type ModelUsage,
  type MessageTurn,
  type ChatProject,
  type EnvironmentThread,
  type WorkspaceEnvironment,
  managedWorkspaceRoute,
  supportsWorkspaceRoute,
  type ProjectValues,
  type ChatSource,
  type ImplementationPlan,
  type AgentContext,
  type RepositoryToolActivity,
  type RepositoryRevision,
  type Checklist,
  type FileCitation,
  type DiscoveryRepository,
  type ConversationTiming,
  type NewInputRequest,
  type NewTask,
  type QueueSnapshot,
  type Repo,
  type RunnerHistoryPage,
  type RunnerRecord,
  type RunnerRegistry,
  type RunnerSample,
  type ScmAccount,
  type StepStart,
  type Task,
  type TaskEvent,
  type TaskEventType,
  type TaskListFilter,
  type ListedTask,
  type TaskNotice,
  type TaskPatch,
  type TaskStore,
  type FollowUpSource,
  type Tla,
  type User,
  type UserMessage,
  type WorkspaceRepo,
} from "@af/core";
import type pg from "pg";
import { acknowledgeJira } from "./jira";
import { ChannelListener } from "./listener";
import {
  executionIdentity,
  type ExecutionRow,
  mapEvent,
  mapInput,
  mapRepo,
  mapTask,
  mapTla,
  mapUser,
  toJson,
  type AgentReport,
  type EventRow,
  type InputRow,
  type RepoRow,
  type TaskRow,
  type TlaRow,
  type UserRow,
} from "./rows";

type Queryable = Pick<pg.Pool, "query">;

// Claim only after checking the request ID. A failed turn rolls back the DELETE,
// and a retry after success needs neither the original bytes nor the upload.
async function claimUploads(
  db: Queryable,
  user: string,
  ids: string[],
  images: boolean,
): Promise<ChatAttachment> {
  const { rows } = await db.query<{ id: string; file: ChatFile }>(
    `DELETE FROM chat_uploads WHERE requester_id=$1 AND id=ANY($2::uuid[])
       AND expires_at > now() RETURNING id, file`,
    [user, ids],
  );
  if (rows.length !== ids.length)
    throw new StoreError("invalid", "An upload expired or is unavailable. Attach the file again.");
  const byId = new Map(rows.map(({ id, file }) => [id, file]));
  const files = ids.map((id) => byId.get(id)!);
  const problem = chatFileProblem(files);
  if (problem) throw new StoreError("invalid", problem);
  if (!images && files.some((file) => file.kind === "image"))
    throw new StoreError("invalid", "Choose a model that accepts images or remove the images.");
  return { kind: "files", files };
}

export interface PgStoreOptions {
  /** End the pool in `close()`. Default false: whoever created the pool closes it. */
  ownsPool?: boolean;
}

/**
 * Whether `$1` (a user id) may submit against the TLA aliased `t`. A workspace
 * (a TLA with an owner) is its owner's alone: not even admins see into it.
 */
const USER_MAY_USE_TLA = `EXISTS (SELECT 1 FROM users u WHERE u.id = $1) AND (
  t.owner_user_id = $1
  OR (t.owner_user_id IS NULL AND (
    EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND u.is_admin)
    OR t.settings->>'submission' = 'any-user'
    OR EXISTS (SELECT 1 FROM tla_members m WHERE m.tla_id = t.id AND m.user_id = $1)
  ))
)`;

const REPO_COLUMNS = `r.id, r.tla_id, t.key AS tla_key, r.name, r.slug, r.scm_provider, r.description,
  r.aliases, r.default_branch, r.setup, r.verify, r.sandbox_image, r.read_only`;

const isTerminal = (status: Task["status"]) => TERMINAL_STATUSES.includes(status);

const SERVICE = "options->>'workflow' = 'conversation'";
const BOX = "options->>'workflow' IS DISTINCT FROM 'conversation'";
// Compare the entire persisted route under the queue lock. A newer database may
// contain destinations this process cannot run. Public box work stays independent.
const MANAGED = `workspace_route = '{"target":"managed","strategy":"isolated"}'::jsonb`;
const INFERENCE = `(${SERVICE} AND ${MANAGED} AND execution_id IS NULL AND publication_id IS NULL)`;
// A command, an edit or a publication a chat queued. The service runs these itself.
const CHAT_WORK = `(${MANAGED} AND (execution_id IS NOT NULL OR publication_id IS NOT NULL))`;
const SLOT_USED =
  "(" +
  BOX +
  " AND (status='running' OR (status='queued' AND (dispatch_until>now() OR (warm_granted AND warm_until>now())))))";
const failedExecution = (failure: ExecutionResult["failure"]): ExecutionResult => ({
  failure,
  // Only a lost lease ends an execution this way here.
  ...(failure === "infrastructure" && { boxFailure: "interrupted" }),
  exitCode: null,
  stdout: "",
  stderr: "",
  durationMs: null,
  truncated: false,
  warm: false,
  timing: {},
});
const ACTIVE_TASK = "status IN ('queued', 'running', 'awaiting_input')";
/**
 * Whether an unread message should start a turn by itself. A sub-agent's report waits
 * while a sibling is still at work or has a report on its way, so the parent reads them
 * together. A report of a turn the requester drove waits for the parent's next turn.
 */
const startsTurn = (task: string, after: string) => `EXISTS (
  SELECT 1 FROM task_events m WHERE m.task_id=${task} AND m.type='user.message' AND m.seq>${after}
    AND NOT m.payload ? 'quiet'
    AND (NOT m.payload ? 'report' OR NOT EXISTS (
      SELECT 1 FROM tasks c WHERE c.parent_task_id=${task}
        AND (c.${ACTIVE_TASK} OR c.agent_report IS NOT NULL))))`;
const MCP_TOKEN_FIELDS = 'id, name, mcp_expires_at AS "expiresAt", last_used_at AS "lastUsedAt"';

function checkCapacity(active: number, limit: number | undefined, count = 1) {
  if (limit !== undefined && active + count > limit) {
    if (count > 1)
      throw new StoreError(
        "too_many_tasks",
        `Starting ${count} chats would exceed the limit of ${limit}. Choose fewer repositories or wait for another chat to finish.`,
      );
    throw new StoreError(
      "too_many_tasks",
      `You have ${active} tasks in progress, which is the limit. Wait for one to finish or cancel one.`,
    );
  }
}

/** The history with the last answer as the requester reads it, so the agent knows what it said. */
function withAnswer(messages: unknown, text: string): unknown {
  if (!Array.isArray(messages)) return messages;
  const last: unknown = messages.at(-1);
  if (!last || typeof last !== "object" || !("role" in last) || last.role !== "assistant")
    return messages;
  return [...(messages.slice(0, -1) as unknown[]), { ...last, content: text }];
}

/**
 * A copy without NUL characters in its strings. jsonb cannot hold them, and tool
 * output (a binary file read as text) can contain them.
 */
function withoutNul(value: unknown): unknown {
  if (typeof value === "string")
    return value.includes("\u0000") ? value.replaceAll("\u0000", "") : value;
  if (Array.isArray(value)) return value.map(withoutNul);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, withoutNul(entry)]),
    );
  }
  return value;
}

function pgCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PgStore implements TaskStore, DirectoryStore, AccountStore, RunnerRegistry {
  readonly pluginActions: PluginActions;
  private readonly listener: ChannelListener;
  private readonly taskListeners = new Set<(notice: TaskNotice) => void>();
  private readonly queueListeners = new Set<() => void>();

  constructor(
    private readonly pool: pg.Pool,
    private readonly options: PgStoreOptions = {},
  ) {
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

  async close(): Promise<void> {
    await this.listener.close();
    this.taskListeners.clear();
    this.queueListeners.clear();
    if (this.options.ownsPool) await this.pool.end();
  }

  private async tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // The notification is part of the inserting statement, so it is delivered at commit.
  private async insertEvent(
    db: Queryable,
    taskId: string,
    type: TaskEventType,
    payload: Record<string, unknown>,
  ): Promise<TaskEvent> {
    try {
      const { rows } = await db.query<EventRow>(
        `WITH e AS (
           INSERT INTO task_events (task_id, type, payload) VALUES ($1, $2, $3) RETURNING *
         )
         SELECT e.*, pg_notify('af_events', json_build_object('taskId', e.task_id, 'seq', e.seq)::text)
         FROM e`,
        [taskId, type, JSON.stringify(payload)],
      );
      return mapEvent(rows[0]!);
    } catch (error) {
      if (pgCode(error) === "23503") throw new StoreError("not_found", `task ${taskId} not found`);
      throw error;
    }
  }

  private async insertMessageEvent(
    db: Queryable,
    taskId: string,
    type: "task.created" | "user.message",
    payload: Record<string, unknown>,
    attachment?: ChatAttachment,
  ) {
    const files = attachment?.kind === "files" ? attachment.files : undefined;
    const event = await this.insertEvent(db, taskId, type, {
      ...payload,
      attachment: attachment?.kind,
      fileCount: files?.length,
    });
    if (files)
      await db.query("INSERT INTO chat_files (message_seq, files) VALUES ($1, $2)", [
        event.seq,
        JSON.stringify(files),
      ]);
  }

  async messageFiles(taskId: string, seq: number): Promise<ChatFile[] | null> {
    const { rows } = await this.pool.query<{ files: ChatFile[] }>(
      `SELECT f.files FROM chat_files f JOIN task_events e ON e.seq = f.message_seq
       WHERE e.task_id = $1 AND f.message_seq = $2`,
      [taskId, seq],
    );
    return rows[0]?.files ?? null;
  }

  async uploadChatFile(user: string, file: ChatFile) {
    return this.tx(async (db) => {
      // Serialize the per-user quota across tabs and API replicas.
      await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
      const { rows } = await db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO chat_uploads(requester_id, file)
         SELECT $1, $2 WHERE (SELECT count(*) FROM chat_uploads
           WHERE requester_id=$1 AND expires_at > now()) < 24
         RETURNING id, expires_at`,
        [user, JSON.stringify(file)],
      );
      const upload = rows[0];
      if (!upload)
        throw new StoreError(
          "invalid",
          "Too many pending uploads. Remove unused files or try again later.",
        );
      return { id: upload.id, expiresAt: upload.expires_at.toISOString() };
    });
  }

  async discardChatUpload(user: string, id: string) {
    await this.pool.query("DELETE FROM chat_uploads WHERE requester_id=$1 AND id=$2", [user, id]);
  }

  async sweepChatUploads() {
    await this.pool.query("DELETE FROM chat_uploads WHERE expires_at <= now()");
  }

  private async notifyQueued(db: Queryable): Promise<void> {
    await db.query("SELECT pg_notify('af_queue', '')");
  }

  private async lockTask(db: Queryable, taskId: string): Promise<TaskRow> {
    const { rows } = await db.query<TaskRow>("SELECT * FROM tasks WHERE id = $1 FOR UPDATE", [
      taskId,
    ]);
    if (!rows[0]) throw new StoreError("not_found", `task ${taskId} not found`);
    return rows[0];
  }

  // ---- PipelineStore ------------------------------------------------------

  async getTask(taskId: string): Promise<Task | null> {
    const { rows } = await this.pool.query<TaskRow>("SELECT * FROM tasks WHERE id = $1", [taskId]);
    return rows[0] ? mapTask(rows[0]) : null;
  }

  async updateTask(taskId: string, patch: TaskPatch): Promise<Task> {
    const sets: string[] = ["updated_at = now()"];
    const values: unknown[] = [taskId];
    const set = (column: string, value: unknown, cast = "") => {
      values.push(value);
      sets.push(`${column} = $${values.length}${cast}`);
    };

    if (patch.phase !== undefined) set("phase", patch.phase);
    if (patch.tlaId !== undefined) set("tla_id", patch.tlaId);
    if (patch.repoId !== undefined) set("repo_id", patch.repoId);
    if (patch.title !== undefined) set("title", patch.title);
    if (patch.state !== undefined) set("state", toJson(patch.state), "::jsonb");
    if (patch.result !== undefined) set("result", toJson(patch.result), "::jsonb");
    if (patch.error !== undefined) set("error", patch.error);
    if (patch.status !== undefined) {
      set("status", patch.status);
      if (patch.status === "running") sets.push("started_at = COALESCE(started_at, now())");
      if (isTerminal(patch.status)) sets.push("finished_at = now()", "cancel_requested = false");
      // Only a claim hands out a lease; any other status means nobody holds the task.
      if (patch.status !== "running") sets.push("locked_by = NULL", "lease_expires_at = NULL");
    }

    return this.tx(async (db) => {
      // A request committed before the worker hands back its lease wins even
      // when the notification is still in flight (including during shutdown).
      if (patch.status === "queued" || patch.status === "completed" || patch.status === "failed") {
        const task = await this.lockTask(db, taskId);
        if (task.status === "running" && task.cancel_requested) return this.cancelTask(db, taskId);
      }
      const { rows } = await db.query<TaskRow>(
        `UPDATE tasks SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
        values,
      );
      if (!rows[0]) throw new StoreError("not_found", `task ${taskId} not found`);
      if (patch.status === "queued") await this.notifyQueued(db);
      return mapTask(rows[0]);
    });
  }

  appendEvent(
    taskId: string,
    type: TaskEventType,
    payload: Record<string, unknown>,
  ): Promise<TaskEvent> {
    return this.insertEvent(this.pool, taskId, type, payload);
  }

  async saveCheckpoint(taskId: string, checkpoint: Checkpoint): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO task_checkpoints (task_id, base_sha, patch) VALUES ($1, $2, $3)
         ON CONFLICT (task_id) DO UPDATE
           SET base_sha = EXCLUDED.base_sha, patch = EXCLUDED.patch, updated_at = now()`,
        [taskId, checkpoint.baseSha, checkpoint.patch],
      );
    } catch (error) {
      if (pgCode(error) === "23503") throw new StoreError("not_found", `task ${taskId} not found`);
      throw error;
    }
  }

  async loadCheckpoint(taskId: string): Promise<Checkpoint | null> {
    const { rows } = await this.pool.query<{ base_sha: string; patch: string }>(
      "SELECT base_sha, patch FROM task_checkpoints WHERE task_id = $1",
      [taskId],
    );
    return rows[0] ? { baseSha: rows[0].base_sha, patch: rows[0].patch } : null;
  }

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
        ...(other && {
          from: other.from,
          ...(other.report && { report: other.report }),
          ...(other.note && { note: other.note }),
        }),
        createdAt: event.createdAt,
      };
    });
  }

  async saveTranscript(
    taskId: string,
    role: TranscriptKey,
    messages: unknown,
    db: Queryable = this.pool,
  ): Promise<void> {
    try {
      await db.query(
        `INSERT INTO task_transcripts (task_id, role, messages) VALUES ($1, $2, $3)
         ON CONFLICT (task_id, role) DO UPDATE
           SET messages = EXCLUDED.messages, updated_at = now()`,
        [taskId, role, JSON.stringify(withoutNul(messages))],
      );
    } catch (error) {
      if (pgCode(error) === "23503") throw new StoreError("not_found", `task ${taskId} not found`);
      throw error;
    }
  }

  async loadTranscript(taskId: string, role: TranscriptKey): Promise<unknown> {
    const { rows } = await this.pool.query<{ messages: unknown }>(
      "SELECT messages FROM task_transcripts WHERE task_id = $1 AND role = $2",
      [taskId, role],
    );
    return rows[0]?.messages ?? null;
  }

  async requestInput(taskId: string, request: NewInputRequest): Promise<InputRequest> {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
      if (task.cancel_requested) throw new StoreError("conflict", "The task is being cancelled.");
      if (isTerminal(task.status)) {
        throw new StoreError("conflict", `task ${taskId} is already ${task.status}`);
      }
      let input: InputRow;
      try {
        const { rows } = await db.query<InputRow>(
          `INSERT INTO input_requests (task_id, kind, question, options, details)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [
            taskId,
            request.kind,
            request.question,
            JSON.stringify(request.options),
            toJson(request.details),
          ],
        );
        input = rows[0]!;
      } catch (error) {
        if (pgCode(error) === "23505") {
          throw new StoreError("conflict", `task ${taskId} already has a pending input request`);
        }
        throw error;
      }
      await db.query(
        `UPDATE tasks SET status = 'awaiting_input', locked_by = NULL, lease_expires_at = NULL,
                          updated_at = now()
         WHERE id = $1`,
        [taskId],
      );
      await this.insertEvent(db, taskId, "input.requested", {
        inputId: input.id,
        kind: request.kind,
        question: request.question,
        options: request.options,
      });
      return mapInput(input);
    });
  }

  async latestAnswer(
    taskId: string,
    kind: InputKind,
  ): Promise<(InputRequest & { answer: InputAnswer }) | null> {
    const { rows } = await this.pool.query<InputRow>(
      `SELECT * FROM input_requests
       WHERE task_id = $1 AND kind = $2 AND status = 'answered' AND answer IS NOT NULL
       ORDER BY answered_at DESC, created_at DESC LIMIT 1`,
      [taskId, kind],
    );
    if (!rows[0]) return null;
    const input = mapInput(rows[0]);
    return { ...input, answer: input.answer! };
  }

  async getRepo(repoId: string): Promise<Repo | null> {
    const { rows } = await this.pool.query<RepoRow>(
      `SELECT ${REPO_COLUMNS} FROM repos r JOIN tlas t ON t.id = r.tla_id WHERE r.id = $1`,
      [repoId],
    );
    return rows[0] ? mapRepo(rows[0]) : null;
  }

  async getTla(tlaId: string, db: Queryable = this.pool): Promise<Tla | null> {
    const { rows } = await db.query<TlaRow>("SELECT * FROM tlas WHERE id = $1", [tlaId]);
    return rows[0] ? mapTla(rows[0]) : null;
  }

  async getUser(userId: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>("SELECT * FROM users WHERE id = $1", [userId]);
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async getAccessibleRepo(
    userId: string,
    repoId: string,
    db: Queryable = this.pool,
  ): Promise<Repo | null> {
    const { rows } = await db.query<RepoRow>(
      `SELECT ${REPO_COLUMNS} FROM repos r JOIN tlas t ON t.id = r.tla_id
       WHERE r.id=$2 AND r.active AND t.active AND ${USER_MAY_USE_TLA}`,
      [userId, repoId],
    );
    return rows[0] ? mapRepo(rows[0]) : null;
  }

  async listReposForUser(userId: string): Promise<Repo[]> {
    const { rows } = await this.pool.query<RepoRow>(
      `SELECT ${REPO_COLUMNS} FROM repos r JOIN tlas t ON t.id = r.tla_id
       WHERE r.active AND t.active AND ${USER_MAY_USE_TLA}
       ORDER BY (t.owner_user_id IS NOT NULL), t.key, lower(r.name)`,
      [userId],
    );
    return rows.map(mapRepo);
  }

  // ---- TaskStore ----------------------------------------------------------

  async environmentThreads(user: string, threads: EnvironmentThread[]) {
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM tasks WHERE requester_id=$1 AND id=ANY($2::uuid[]) AND environment IS NOT NULL",
      [user, threads.map((t) => t.taskId)],
    );
    return threads.filter((t) => rows.some((r) => r.id === t.taskId));
  }

  async projects(user: string) {
    return listProjects(this.pool, user);
  }

  async project(user: string, id: string) {
    return findProject(this.pool, user, id);
  }

  async saveProject(user: string, project: ProjectValues, repos: Repo[]) {
    return this.tx(async (db) => {
      await this.checkSources(db, user, repos);
      return saveProject(db, user, project, repos);
    });
  }

  async deleteProject(user: string, id: string, version: number) {
    await this.tx((db) => deleteProject(db, user, { id, version }));
  }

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
    await this.tx((db) => deleteProject(db, user, { id }));
  }

  private async checkSources(db: Queryable, user: string, sources: (Repo | ChatSource)[]) {
    const accessible: Repo[] = [];
    for (const item of sources) {
      const repo = await this.getAccessibleRepo(user, item.id, db);
      if (
        !repo ||
        repo.tlaId !== item.tlaId ||
        repo.slug !== item.slug ||
        repo.tlaKey !== ("revision" in item ? item.tla : item.tlaKey) ||
        repo.name !== ("revision" in item ? item.repo : item.name) ||
        repo.scmProvider !== ("revision" in item ? item.revision.provider : item.scmProvider)
      )
        throw new StoreError("conflict", "Repository access changed. Review your selection.");
      accessible.push(repo);
    }
    return accessible;
  }

  /** Bind the current turn without replaying the user message or releasing its lease. */
  async selectConversationRepository(
    taskId: string,
    worker: string,
    through: number,
    primary: Repo,
    revision: RepositoryRevision,
  ) {
    return this.tx(async (db) => {
      const { rows } = await db.query<TaskRow>(
        `SELECT * FROM tasks WHERE id=$1 AND ${INFERENCE} AND status='running'
         AND locked_by=$2 AND lease_expires_at > clock_timestamp() FOR UPDATE`,
        [taskId, worker],
      );
      const task = rows[0];
      if (
        !task ||
        task.cancel_requested ||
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
      const [repo] = await this.checkSources(db, task.requester_id, [primary]);
      if (!repo || repo.readOnly) return;
      delete state.autoSelect;
      state.intent = "edit";
      state.baseBranch = revision.ref;
      state.baseSha = revision.sha;
      state.pinnedConversation = true;
      state.pinnedSlug = repo.slug;
      state.pinnedProvider = revision.provider;
      const options = { ...task.options, scopeVersion: (task.options.scopeVersion ?? 0) + 1 };
      const updated = await db.query<TaskRow>(
        "UPDATE tasks SET tla_id=$2,repo_id=$3,state=$4,options=$5,updated_at=now() WHERE id=$1 RETURNING *",
        [taskId, repo.tlaId, repo.id, toJson(state), toJson(options)],
      );
      await this.insertEvent(db, taskId, "task.status", { status: "running" });
      return mapTask(updated.rows[0]!);
    });
  }

  /** Gives a chat the commits its turn just read, and the request that its work goes to. */
  async openConversation(taskId: string, worker: string, opened: OpenedChat) {
    const { revision, sources, request } = opened;
    return this.tx(async (db) => {
      const { rows } = await db.query<TaskRow>(
        `SELECT * FROM tasks WHERE id=$1 AND ${INFERENCE} AND status='running'
         AND locked_by=$2 AND lease_expires_at > clock_timestamp() FOR UPDATE`,
        [taskId, worker],
      );
      const task = rows[0];
      if (!task || task.cancel_requested || task.repo_id !== opened.repo.id) return;
      const { opening, ...state } = parseState(task.state);
      if (!opening) return;
      const [repo] = await this.checkSources(db, task.requester_id, [opened.repo, ...sources]);
      state.baseBranch = revision.ref;
      state.baseSha = revision.sha;
      state.pinnedConversation = true;
      state.pinnedSlug = repo!.slug;
      state.pinnedProvider = revision.provider;
      if (request) state.request = request.work;
      const options = {
        ...task.options,
        ...(sources.length && { contextRepos: sources }),
        ...(request && { baseBranch: revision.ref }),
      };
      const updated = await db.query<TaskRow>(
        "UPDATE tasks SET state=$2,options=$3,updated_at=now() WHERE id=$1 RETURNING *",
        [taskId, toJson(state), toJson(options)],
      );
      if (request) await adoptRequest(db, { ...task, state }, repo!, request.adopt);
      await this.insertEvent(db, taskId, "task.status", { status: "running" });
      return mapTask(updated.rows[0]!);
    });
  }

  /** The chat as it would be, working in another of its repositories. Nothing is stored. */
  private async workingElsewhere(
    db: Queryable,
    task: TaskRow,
    repoId: string,
  ): Promise<TaskRow | undefined> {
    if (repoId === task.repo_id) return task;
    const state = parseState(task.state);
    const source = task.options.contextRepos?.find(({ id }) => id === repoId);
    const left =
      task.repo_id && (await this.getAccessibleRepo(task.requester_id, task.repo_id, db));
    const target = source && (await this.getAccessibleRepo(task.requester_id, repoId, db));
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
  private async moveWork(db: Queryable, task: TaskRow, repoId: string): Promise<TaskRow> {
    if (repoId === task.repo_id) return task;
    // An unfinished edit is resumed or dropped where it was made.
    const { partial } = await versions(db, task);
    const moved = await this.workingElsewhere(db, task, repoId);
    if (partial || !moved || task.options.setupEnvironment || task.options.reviewOnly) conflict();
    await unlocked(db, task);
    const { rows } = await db.query<TaskRow>(
      "UPDATE tasks SET repo_id=$2,tla_id=$3,state=$4,options=$5,updated_at=now() WHERE id=$1 RETURNING *",
      [task.id, moved.repo_id, moved.tla_id, toJson(moved.state), toJson(moved.options)],
    );
    return rows[0]!;
  }

  /**
   * Move a running turn's work to another of the chat's repositories, on the same lease. What
   * it edited so far is saved first, so each repository keeps a draft of its own.
   */
  async moveConversation(
    taskId: string,
    worker: string,
    repoId: string,
    saveDraft?: string,
  ): Promise<Task | "limit" | undefined> {
    try {
      return await this.tx(async (db) => {
        const { rows } = await db.query<TaskRow>(
          `SELECT * FROM tasks WHERE id=$1 AND ${INFERENCE} AND status='running'
           AND locked_by=$2 AND lease_expires_at > clock_timestamp() FOR UPDATE`,
          [taskId, worker],
        );
        const task = rows[0];
        if (!task || task.cancel_requested || task.execution_id || task.parent_task_id) return;
        const state = parseState(task.state);
        if (
          (state.intent && state.intent !== "edit") ||
          state.publicationRevision ||
          state.reviewFix?.turn === state.turn
        )
          return;
        const count = state.moves?.turn === state.turn ? state.moves.count : 0;
        if (count >= MAX_MOVES) return "limit";
        if ((await this.getAccessibleRepo(task.requester_id, repoId, db))?.readOnly !== false)
          return;
        if (saveDraft) await this.saveTurnDraft(db, task, saveDraft);
        return mapTask(
          await this.moveWork(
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

  /**
   * The agent pushes what it has in the middle of its turn. The turn gives up its lease and goes
   * on with what came of the push once that ended. "newer": the requester wrote something the turn
   * has not read, which can change what they want.
   */
  async publishWork(
    taskId: string,
    worker: string,
    {
      offer,
      saveDraft,
      ...paused
    }: Omit<PausedTurn, "turn"> & { offer: PublicationOffer; saveDraft?: string | undefined },
  ): Promise<"started" | "newer" | "lease" | { refused: string }> {
    return this.tx(async (db) => {
      const { rows } = await db.query<TaskRow>(
        `SELECT * FROM tasks WHERE id=$1 AND ${INFERENCE} AND status='running'
           AND locked_by=$2 AND lease_expires_at > clock_timestamp() FOR UPDATE`,
        [taskId, worker],
      );
      const task = rows[0];
      if (!task || task.cancel_requested) return "lease";
      // The button asked for a push of what there was. From here on it is a turn like any other.
      const { publicationRevision: _, createRequest: __, ...state } = parseState(task.state);
      await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [taskId, toJson(state)]);
      const unread = await db.query(
        "SELECT 1 FROM task_events WHERE task_id=$1 AND type='user.message' AND seq>$2 LIMIT 1",
        [taskId, paused.checkpoint.through],
      );
      if (unread.rowCount) return "newer";
      const previous = (await latest(db, task, true))?.receipt;
      await db.query("SAVEPOINT push");
      try {
        if (saveDraft) await this.saveTurnDraft(db, task, saveDraft);
        await this.publications(db, { ...task, state }).submit(
          {
            action: "prepare",
            requestId: randomUUID(),
            revision: offer.revision,
            branch: previous?.branch ?? "agent-factory/" + randomUUID().slice(0, 12),
            message: offer.message,
            ...(!previous &&
              state.pinnedProvider !== "git" && { request: offer.request, createRequest: true }),
          },
          // The requester's message asked for the push, so nothing is left to confirm.
          true,
          { ...paused, turn: state.turn },
        );
        return "started";
      } catch (error) {
        if (!(error instanceof StoreError)) throw error;
        await db.query("ROLLBACK TO SAVEPOINT push");
        return { refused: error.message };
      }
    });
  }

  /** Whether a turn that the button started ends with a preview for the requester to confirm. */
  async needsPreview(taskId: string): Promise<boolean> {
    const { rows } = await this.pool.query<TaskRow>("SELECT * FROM tasks WHERE id=$1", [taskId]);
    return !!rows[0] && needsPreview(this.pool, rows[0]);
  }

  async setChatRepositories(
    user: string,
    id: string,
    version: number,
    primary: Repo,
    contextRepos: ChatSource[],
    revision?: RepositoryRevision,
    expectedTurn?: number,
  ) {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, id);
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
      await this.checkSources(db, user, [primary, ...contextRepos]);
      // One that comes back returns to the commit its draft was made on.
      const pinned = await Promise.all(
        contextRepos.map(async (source) => {
          const { current } = await versions(db, { id, repo_id: source.id });
          return current?.slug === source.slug ? { ...source, revision: current.base } : source;
        }),
      );
      const state = parseState(task.state);
      if (expectedTurn !== undefined && state.turn !== expectedTurn)
        throw new StoreError("conflict", "The chat changed. Review the latest request.");
      if (!task.repo_id && revision) {
        state.baseBranch = revision.ref;
        state.baseSha = revision.sha;
        state.pinnedConversation = true;
        state.pinnedSlug = primary.slug;
        state.pinnedProvider = revision.provider;
      }
      delete state.implementationPlan;
      delete state.approvedPlanId;
      // These were read just now. Only a request is still to be opened.
      if (state.opening && state.request) state.opening.sources = [];
      else delete state.opening;
      const options = { ...task.options, scopeVersion: version + 1, contextRepos: pinned };
      const { rows } = await db.query<TaskRow>(
        "UPDATE tasks SET tla_id=$2,repo_id=$3,state=$4,options=$5,updated_at=now() WHERE id=$1 RETURNING *",
        [id, primary.tlaId, primary.id, toJson(state), toJson(options)],
      );
      return mapTask(rows[0]!);
    });
  }

  async createTask(input: NewTask): Promise<Task & { replayed?: boolean }> {
    const { requesterId, requestId, maxActiveTasks, options, repo } = input;
    // Validate before a retry can return an existing task. The sole enabled route
    // and its implicit legacy equivalent share the original request fingerprint.
    if (
      input.workspaceRoute !== undefined &&
      (options.workflow !== "conversation" ||
        !supportsWorkspaceRoute(undefined, input.workspaceRoute))
    )
      throw new StoreError("invalid", "Unsupported workspace route.");
    return this.tx(async (db) => {
      // Serialize with other submissions and review starts, even across API replicas.
      if (requestId || maxActiveTasks !== undefined) {
        await db.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [requesterId]);
      }
      let fingerprint: string | undefined;
      if (requestId) {
        // Repository aliases resolve to the same target. Generated titles and mutable
        // task state must not change the identity of the initial request.
        fingerprint = createHash("sha256")
          .update(
            JSON.stringify([
              repo?.id,
              input.prompt,
              ...(options.workflow ? [{ workflow: options.workflow }] : []),
              ...(input.state?.intent
                ? [
                    input.state.intent,
                    input.uploads
                      ? { kind: "uploads", ids: input.uploads.ids }
                      : input.state.attachment,
                  ]
                : []),
              ...(input.state?.autoSelect ? [{ autoSelect: true }] : []),
              options.baseBranch,
              options.pullRequest,
              options.maxReviewRounds,
              // Keep pre-picker fingerprints identical for requests without a selection.
              ...(options.model ? [options.model] : []),
              ...(options.effort ? [{ effort: options.effort }] : []),
              ...(input.projectId ? [{ projectId: input.projectId }] : []),
              ...(options.prepareEnvironment ? [{ prepareEnvironment: true }] : []),
              ...(options.setupEnvironment ? [{ setupEnvironment: true }] : []),
              ...(input.editRepoIds ? [{ editRepos: input.editRepoIds }] : []),
              ...(input.environment
                ? [{ environment: [input.environment.id, input.environment.version] }]
                : []),
              ...(options.contextRepos?.length || input.opening?.sources.length
                ? [{ sources: (options.contextRepos ?? input.opening!.sources).map((r) => r.id) }]
                : []),
            ]),
          )
          .digest("hex");
        const { rows } = await db.query<TaskRow & { fingerprint: string }>(
          `SELECT t.*, s.fingerprint FROM task_submissions s
           JOIN tasks t ON t.id=s.task_id AND t.requester_id=s.requester_id
           WHERE s.requester_id=$1 AND s.request_id=$2`,
          [requesterId, requestId],
        );
        if (rows[0]) {
          if (rows[0].fingerprint === "deleted-group-root")
            throw new StoreError(
              "conflict",
              "The original chat was deleted. Review the surviving repository chats before starting another group.",
            );
          if (
            rows[0].fingerprint !== fingerprint ||
            (options.workflow === "conversation" &&
              !supportsWorkspaceRoute(undefined, rows[0].workspace_route))
          ) {
            throw new StoreError(
              "conflict",
              "This request ID was already used for different work.",
            );
          }
          return { ...mapTask(rows[0]), replayed: true };
        }
      }
      if (maxActiveTasks !== undefined) {
        checkCapacity(
          await this.countActiveTasks(requesterId, db, options.workflow === "conversation"),
          maxActiveTasks,
          1 + (input.editRepoIds?.length ?? 0),
        );
      }
      if (input.uploads && input.state) {
        const attachment = await claimUploads(
          db,
          requesterId,
          input.uploads.ids,
          input.uploads.images,
        );
        input = { ...input, state: { ...input.state, attachment } };
      }
      const task = await this.insertTask(db, input);
      if (input.jiraCommentId) await acknowledgeJira(db, input.jiraCommentId, requesterId, task.id);
      if (
        input.suggestionId &&
        !(await takeSuggestion(db, requesterId, input.suggestionId, task.id))
      )
        throw new StoreError("conflict", "This suggestion is no longer open. Refresh the list.");
      if (requestId) {
        await db.query(
          "INSERT INTO task_submissions (requester_id, request_id, task_id, fingerprint) VALUES ($1,$2,$3,$4)",
          [requesterId, requestId, task.id, fingerprint],
        );
      }
      return task;
    });
  }

  async finishOpeningTitle(taskId: string, provisional: string, title: string): Promise<void> {
    // A short chat can finish before its title arrives. Only touch the display name.
    await this.pool.query(
      `UPDATE tasks SET title = $3, updated_at = now()
       WHERE id = $1 AND title = $2 AND state->>'turn' = '1'
         AND NOT cancel_requested AND archived_at IS NULL
         AND (status IN ('queued', 'running') OR (${SERVICE} AND status = 'completed'))`,
      [taskId, provisional, title],
    );
  }

  private async insertTask(db: Queryable, input: NewTask): Promise<Task> {
    const { opening } = input;
    const context = [...(input.options.contextRepos ?? []), ...(opening?.sources ?? [])];
    if (opening && input.state) {
      const sources = opening.sources.map(({ id, tlaId, tlaKey: tla, name: repo, slug }) => ({
        ...{ id, tlaId, tla, repo, slug },
      }));
      input = { ...input, state: { ...input.state, opening: { sources } } };
    }
    if (
      input.options.setupEnvironment &&
      (!input.repo ||
        input.options.workflow !== "conversation" ||
        input.state?.intent !== "ask" ||
        !input.state.pinnedConversation ||
        !input.state.baseSha ||
        input.environment ||
        input.options.prepareEnvironment ||
        input.editRepoIds)
    )
      throw new StoreError("invalid", "Environment setup requires a pinned read-only chat.");
    if (input.environment && (!input.repo || input.options.workflow !== "conversation"))
      throw new StoreError("invalid", "Environments require a repository chat.");
    const accessible =
      input.repo && (input.environment || input.options.setupEnvironment || context.length)
        ? await this.checkSources(db, input.requesterId, [input.repo, ...context])
        : [];
    const { projectId, snapshot } = await launchProject(db, input.requesterId, input, [
      ...(input.repo ? [input.repo] : []),
      ...context,
    ]);
    input = { ...input, projectId };
    if (!input.editRepoIds) return this.insertOneTask(db, input, snapshot);
    const launches = environmentLaunches(input, accessible, snapshot);
    const created: Task[] = [];
    for (const { taskId, task } of launches)
      created.push(await this.insertOneTask(db, task, snapshot, taskId));
    return created[0]!;
  }

  private async insertOneTask(
    db: Queryable,
    input: NewTask,
    snapshot?: WorkspaceEnvironment,
    taskId?: string,
  ): Promise<Task> {
    const title =
      input.options.prepareEnvironment && snapshot && input.repo
        ? ("Prepare " + snapshot.name + " · " + input.repo.name).slice(0, 120)
        : input.title;
    const { rows } = await db.query<TaskRow>(
      `INSERT INTO tasks (requester_id, prompt, title, options, tla_id, repo_id, state,project_id,environment,id,workspace_route,analyst_session_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7,$8,$9,coalesce($10::uuid,gen_random_uuid()),$11,$12) RETURNING *`,
      [
        input.requesterId,
        input.prompt,
        title,
        JSON.stringify({ startSource: "manual", model: input.defaultModel, ...input.options }),
        input.repo?.tlaId,
        input.repo?.id,
        toJson(input.state),
        input.projectId,
        toJson(snapshot),
        taskId,
        toJson(input.workspaceRoute ?? managedWorkspaceRoute),
        input.options.workflow === "conversation" ? input.analystSessionId : null,
      ],
    );
    const task = rows[0]!;
    await this.insertMessageEvent(
      db,
      task.id,
      "task.created",
      { title, intent: input.state?.intent },
      input.state?.attachment,
    );
    if (input.repo && !input.options.workflow) {
      await this.insertEvent(db, task.id, "repo.resolved", {
        tla: input.repo.tlaKey,
        repo: input.repo.name,
        slug: input.repo.slug,
        reason: "selected by the requester",
      });
    }
    await this.notifyQueued(db);
    return mapTask(task);
  }

  async getTaskForUser(taskId: string, userId: string): Promise<Task | null> {
    const { rows } = await this.pool.query<TaskRow>(
      "SELECT * FROM tasks WHERE id = $1 AND requester_id = $2",
      [taskId, userId],
    );
    return rows[0] ? mapTask(rows[0]) : null;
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

  async listTasksForUser(userId: string, filter: TaskListFilter): Promise<ListedTask[]> {
    const values: unknown[] = [userId];
    const where = ["requester_id = $1"];
    // A sub-agent is listed with its parent (listAgentsOf). The archive is flat.
    where.push(
      filter.archived
        ? "archived_at IS NOT NULL"
        : "archived_at IS NULL AND parent_task_id IS NULL",
    );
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

  async listTasksById(ids: string[]): Promise<ListedTask[]> {
    if (!ids.length) return [];
    return this.listWithNames("SELECT * FROM tasks WHERE id=ANY($1::uuid[])", [ids]);
  }

  private async listWithNames(select: string, values: unknown[]): Promise<ListedTask[]> {
    // Limit before joining names and repositories.
    const { rows } = await this.pool.query<
      TaskRow & {
        exact_time: string;
        display_name: string;
        repo_name: string | null;
        read_only: boolean;
        slug: string;
        scm_provider: string;
        tla_key: string | null;
      }
    >(
      `SELECT page.*, u.display_name, r.name AS repo_name, r.read_only, r.slug, r.scm_provider, t.key AS tla_key,
              to_char(page.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact_time
       FROM (${select}) page
       JOIN users u ON u.id=page.requester_id
       LEFT JOIN repos r ON r.id=page.repo_id
       LEFT JOIN tlas t ON t.id=COALESCE(r.tla_id,page.tla_id)
       ORDER BY page.created_at DESC,page.id DESC`,
      values,
    );
    return rows.map((row) => ({
      ...mapTask(row),
      createdAtExact: row.exact_time,
      names: {
        requester: { displayName: row.display_name },
        repo:
          row.repo_name === null
            ? null
            : {
                name: row.repo_name,
                slug: row.slug,
                scmProvider: row.scm_provider,
                ...(row.read_only && { readOnly: true }),
              },
        tla: row.tla_key,
      },
    }));
  }

  async listTaskActivity(ids: string[]): Promise<TaskEvent[]> {
    if (!ids.length) return [];
    const { rows } = await this.pool.query<EventRow>(
      `SELECT e.* FROM unnest($1::uuid[]) AS t(id)
       CROSS JOIN (VALUES ('step.started'),('agent.tool'),('task.log'),('task.completed'),
                          ('task.failed'),('task.cancelled'),('input.requested')) AS k(kind)
       CROSS JOIN LATERAL (
         SELECT * FROM task_events WHERE task_id=t.id AND type=k.kind AND (
           type IN ('step.started','task.completed','task.failed','task.cancelled','input.requested')
           OR (type='agent.tool' AND payload->>'phase' IS DISTINCT FROM 'finished')
           OR (type='task.log' AND payload->>'kind'='sandbox.stats'))
         ORDER BY seq DESC LIMIT 1
       ) e ORDER BY e.seq`,
      [ids],
    );
    return rows.map(mapEvent);
  }

  async listEvents(taskId: string, afterSeq: number, limit: number): Promise<TaskEvent[]> {
    const { rows } = await this.pool.query<EventRow>(
      "SELECT * FROM task_events WHERE task_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
      [taskId, afterSeq, limit],
    );
    return rows.map(mapEvent);
  }

  async getPendingInput(taskId: string): Promise<InputRequest | null> {
    const { rows } = await this.pool.query<InputRow>(
      "SELECT * FROM input_requests WHERE task_id = $1 AND status = 'pending'",
      [taskId],
    );
    return rows[0] ? mapInput(rows[0]) : null;
  }

  async answerInput(taskId: string, inputId: string, answer: InputAnswer): Promise<InputRequest> {
    return this.tx(async (db) => {
      // The task first, then its question, as everything else that changes both does:
      // the other order deadlocks with a cancel of the same task.
      const task = await this.lockTask(db, taskId);
      const found = await db.query<InputRow>(
        "SELECT * FROM input_requests WHERE id = $1 AND task_id = $2 FOR UPDATE",
        [inputId, taskId],
      );
      const existing = found.rows[0];
      if (!existing) throw new StoreError("not_found", `input request ${inputId} not found`);
      if (existing.status !== "pending") {
        throw new StoreError("conflict", `input request ${inputId} is ${existing.status}`);
      }
      if (task.status !== "awaiting_input") {
        throw new StoreError("conflict", `task ${taskId} is ${task.status}, not awaiting input`);
      }
      const { rows } = await db.query<InputRow>(
        `UPDATE input_requests SET status = 'answered', answer = $2, answered_at = now()
         WHERE id = $1 RETURNING *`,
        [inputId, JSON.stringify(answer)],
      );
      await db.query(
        `UPDATE tasks SET status = 'queued', locked_by = NULL, lease_expires_at = NULL,
                          updated_at = now()
         WHERE id = $1`,
        [taskId],
      );
      await this.insertEvent(db, taskId, "input.answered", {
        inputId,
        kind: existing.kind,
        answer,
      });
      await this.notifyQueued(db);
      return mapInput(rows[0]!);
    });
  }

  get sideChats() {
    return new SideChats(this.pool);
  }

  get documents() {
    return new ChatDocuments(this.pool);
  }

  get shares() {
    return new ChatShares(this.pool);
  }

  /** Only the turn that holds the chat writes its documents. */
  async saveDocument(
    taskId: string,
    workerId: string,
    input: Parameters<typeof ChatDocuments.save>[2],
  ): Promise<SaveDocumentResult | { refused: "lease" }> {
    return this.tx(async (db) => {
      const { rowCount } = await db.query(
        `SELECT 1 FROM tasks
         WHERE id=$1 AND ${INFERENCE} AND status='running' AND locked_by=$2
           AND lease_expires_at > clock_timestamp() AND NOT cancel_requested FOR UPDATE`,
        [taskId, workerId],
      );
      return rowCount ? ChatDocuments.save(db, taskId, input) : { refused: "lease" as const };
    });
  }

  get memories() {
    return new UserMemories(this.pool);
  }

  get suggestions() {
    return new RequestSuggestions(this.pool);
  }

  get skills() {
    return new UserSkills(this.pool);
  }

  async saveSkill(userId: string, skill: SaveSkill): Promise<Skill> {
    return this.tx((db) => UserSkills.save(db, userId, skill));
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
    return this.tx(async (db) => {
      const { rows } = await db.query<{ requester_id: string }>(
        `SELECT requester_id FROM tasks
         WHERE id=$1 AND ${INFERENCE} AND status='running' AND locked_by=$2
           AND lease_expires_at > clock_timestamp() AND NOT cancel_requested FOR UPDATE`,
        [taskId, workerId],
      );
      return rows[0]
        ? SkillDrafts.propose(db, { taskId, userId: rows[0].requester_id, turn }, skill, changes)
        : { refused: "lease" as const };
    });
  }

  /**
   * Holds the chat for a turn that is about to do what it proposed. `newer`: the requester wrote
   * something this turn has not read, which may take it back.
   */
  private async acting(db: Queryable, { taskId, worker, through }: ActingTurn) {
    const { rows } = await db.query<{ requester_id: string; newer: boolean }>(
      `SELECT requester_id, EXISTS (SELECT 1 FROM task_events e WHERE e.task_id=tasks.id
           AND e.type='user.message' AND e.seq>$3 AND NOT e.payload ? 'from') AS newer FROM tasks
       WHERE id=$1 AND ${INFERENCE} AND status='running' AND locked_by=$2
         AND lease_expires_at > clock_timestamp() AND NOT cancel_requested FOR UPDATE`,
      [taskId, worker, through],
    );
    if (!rows[0]) return { refused: "lease" as const };
    return rows[0].newer ? { refused: "newer" as const } : { userId: rows[0].requester_id };
  }

  /** Taken before anything is sent, so that it is never sent twice. Undefined: it is the turn's. */
  async claimPluginAction(
    turn: ActingTurn,
    id: string,
    connectionId: string,
  ): Promise<"lease" | "newer" | "gone" | undefined> {
    return this.tx(async (db) => {
      const chat = await this.acting(db, turn);
      if ("refused" in chat) return chat.refused;
      return (await new PluginActions(db).claim(turn, id, connectionId)) ? undefined : "gone";
    });
  }

  /** Saves the skill the chat's agent wrote last, as the requester was shown it. */
  async saveProposedSkill(
    turn: ActingTurn,
    id: string,
  ): Promise<"lease" | "newer" | "gone" | undefined> {
    return this.tx(async (db) => {
      const chat = await this.acting(db, turn);
      if ("refused" in chat) return chat.refused;
      const saved = await SkillDrafts.save(db, { ...turn, userId: chat.userId }, id);
      return saved ? undefined : "gone";
    });
  }

  /** The person changes their own memories, on the settings page. */
  async changeMemories(userId: string, changes: MemoryChanges): Promise<ChangeMemoriesResult> {
    return this.tx((db) => UserMemories.change(db, userId, changes));
  }

  /** Only the turn that holds the chat changes its requester's memories. */
  async learnMemories(
    taskId: string,
    workerId: string,
    changes: MemoryChanges,
  ): Promise<ChangeMemoriesResult | { refused: "lease" }> {
    return this.tx(async (db) => {
      const { rows } = await db.query<{ requester_id: string }>(
        `SELECT requester_id FROM tasks
         WHERE id=$1 AND ${INFERENCE} AND status='running' AND locked_by=$2
           AND lease_expires_at > clock_timestamp() AND NOT cancel_requested FOR UPDATE`,
        [taskId, workerId],
      );
      return rows[0]
        ? UserMemories.change(db, rows[0].requester_id, changes, taskId)
        : { refused: "lease" as const };
    });
  }

  get discussionActions() {
    return new DiscussionActions(this.pool);
  }

  reviewHistory(user: string, scope: ReviewScope, url: string) {
    return reviewHistory(this.pool, user, scope, url);
  }

  async askReview(
    user: string,
    scope: ReviewScope,
    url: string,
    input: ReviewQuestion,
    limit?: number,
  ) {
    // Store only the selected job IDs alongside its MR pin. No trace or excerpt.
    const pin = input.job ? { ...input.pin, job: input.job } : input.pin;
    return this.tx(async (db) => {
      await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
      const prior = await db.query<{ task_id: string; turn: number; same: boolean }>(
        "SELECT task_id,turn,scope=$3 AND pin=$4 AND question=$5 AS same FROM private_reviews WHERE requester_id=$1 AND request_id=$2",
        [user, input.requestId, scope, pin, input.question],
      );
      if (prior.rows[0]) {
        if (!prior.rows[0].same) conflict();
        return { taskId: prior.rows[0].task_id, turn: prior.rows[0].turn };
      }
      const task = await reviewTask(db, user, scope, url, true);
      if (task) {
        await unlocked(db, task);
        if (!isTerminal(task.status))
          throw new StoreError("conflict", "Wait for the current turn to finish.");
      }
      if (limit !== undefined) checkCapacity(await this.countActiveTasks(user, db, true), limit);
      let taskId: string,
        turn = 1;
      if (task) {
        taskId = task.id;
        turn = parseState(task.state).turn + 1;
        // Do not clear the original coding pin, even during a read-only rollout.
        await db.query(
          `UPDATE tasks SET status='queued',state=jsonb_set(state,'{turn}',to_jsonb($2::int)),
          error=NULL,finished_at=NULL,cancel_requested=false,attempts=0,updated_at=now(),queued_at=now()
          WHERE id=$1`,
          [taskId, turn],
        );
        await this.insertEvent(db, taskId, "task.status", { status: "queued" });
        await this.notifyQueued(db);
      } else {
        const { project, iid } = scope;
        taskId = (
          await this.insertTask(db, {
            requesterId: user,
            title: "Review !" + iid,
            prompt: "Open Reviews to read this conversation.",
            state: initialState(),
            options: { workflow: "conversation", reviewOnly: { project, iid } },
          })
        ).id;
      }
      await db.query(
        "INSERT INTO private_reviews(task_id,turn,requester_id,request_id,scope,pin,question) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [taskId, turn, user, input.requestId, scope, pin, input.question],
      );
      return { taskId, turn };
    });
  }

  // Serialize with the queue under lockTask. A fresh turn can adopt the sending
  // login. A mixed-session turn loses delegation until the next idle follow-up.
  private async bindAnalystSession(db: Queryable, task: TaskRow, sessionId?: string) {
    if (task.options.workflow !== "conversation" || task.analyst_session_id === (sessionId ?? null))
      return;
    const next = isTerminal(task.status) ? sessionId : null;
    if (next || task.analyst_session_id)
      await db.query("UPDATE tasks SET analyst_session_id=$2 WHERE id=$1", [task.id, next]);
  }

  async postMessage(
    taskId: string,
    text: string,
    requestId?: string,
    turn?: MessageTurn,
    scopeVersion?: number,
    queue = false,
    origin?: { sideChatId: string } | Omit<NonNullable<PipelineState["reviewFix"]>, "turn">,
    analystSessionId?: string,
    imageModels: readonly string[] = [],
  ): Promise<Task> {
    return this.tx(async (db) => {
      let task = await this.lockTask(db, taskId);
      if (
        task.options.setupEnvironment &&
        turn &&
        (turn.intent !== "ask" || turn.approvedPlanId || turn.attachment)
      )
        conflict();
      if (task.options.reviewOnly || (!isTerminal(task.status) && (await reviewTurn(db, task))))
        throw new StoreError("conflict", "Ask about this merge request in Reviews.");
      const fix = origin && !("sideChatId" in origin) ? origin : undefined;
      const sideChatId = origin && "sideChatId" in origin ? origin.sideChatId : undefined;
      const key =
        task.options.workflow === "conversation" || queue || sideChatId ? requestId : undefined;
      if (
        sideChatId &&
        (!key || queue || turn?.model || turn?.effort || turn?.attachment || turn?.approvedPlanId)
      )
        throw new StoreError("invalid", "Confirm one side chat request without changing settings.");
      if (turn && !key) throw new StoreError("invalid", "Choose a chat and include a request ID.");
      if (
        fix &&
        (turn?.intent !== "edit" ||
          fix.user !== task.requester_id ||
          fix.input.taskId !== taskId ||
          fix.input.requestId !== key)
      )
        conflict();
      // Preserve legacy v0 retry keys. The same words in another scope are a different turn.
      const fingerprint =
        queue || turn || scopeVersion || sideChatId
          ? createHash("sha256")
              .update(
                JSON.stringify(
                  sideChatId
                    ? ["sideChat", sideChatId, turn, scopeVersion]
                    : queue
                      ? ["queue", turn, scopeVersion]
                      : fix
                        ? [turn, fix.input]
                        : scopeVersion
                          ? [turn, scopeVersion]
                          : turn,
                ),
              )
              .digest("hex")
          : undefined;
      const metadata = {
        intent: turn?.intent,
        approvedPlanId: turn?.approvedPlanId,
        model: turn?.model,
        effort: turn?.effort,
        previousModel:
          turn?.model && turn.model !== task.options.model ? task.options.model : undefined,
        fingerprint,
        sideChatId,
      };
      if (key) {
        const prior = await db.query<{ text: string; fingerprint: string | null }>(
          `SELECT payload->>'text' AS text, payload->>'fingerprint' AS fingerprint FROM task_events
           WHERE task_id=$1 AND type IN ('user.message','message.queued') AND payload ? 'requestId' AND payload->>'requestId'=$2`,
          [taskId, key],
        );
        if (prior.rows[0]) {
          if (
            prior.rows[0].text !== text ||
            (prior.rows[0].fingerprint ?? undefined) !== fingerprint
          )
            throw new StoreError("conflict", "This request ID already belongs to another message.");
          return mapTask(task);
        }
      }
      // A retried prompt may already have handed off to the publication worker.
      await unlocked(db, task, !fix && !turn?.publicationRevision);
      // Bind confirmation to the actual preview, in the same transaction as
      // the ordinary steer/follow-up. A retry returns above, even after reload.
      if (sideChatId) {
        const result = await db.query(
          `UPDATE side_chat_turns SET sent=true WHERE task_id=$1 AND chat_id=$2 AND id=$3
           AND NOT sent AND (CASE WHEN kind='request' THEN text ELSE question END)=$4`,
          [taskId, sideChatId, key, text],
        );
        if (!result.rowCount)
          throw new StoreError(
            "conflict",
            "This side chat request is unavailable or already sent.",
          );
      }
      if (fix && isTerminal(task.status)) {
        const target = task.options.contextRepos?.find(({ slug }) => slug === fix.slug);
        if (target) task = await this.moveWork(db, task, target.id);
      }
      if (!fix && (task.options.scopeVersion ?? 0) !== (scopeVersion ?? 0))
        throw new StoreError("conflict", "The repositories changed. Review them before sending.");
      if (task.status === "awaiting_input") {
        throw new StoreError("conflict", `task ${taskId} is waiting for an answer to its question`);
      }
      if (task.status === "running" && task.cancel_requested) {
        throw new StoreError("conflict", `task ${taskId} is being cancelled`);
      }
      if (turn?.publicationRevision && isTerminal(task.status)) {
        // Asked for from Changes, where any of the chat's repositories can be shown.
        const { rows } = await db.query<{ repo_id: string }>(
          "SELECT repo_id FROM private_drafts WHERE task_id=$1 AND id=$2",
          [taskId, turn.publicationRevision],
        );
        if (rows[0]) task = await this.moveWork(db, task, rows[0].repo_id);
      }
      if (turn?.publicationRevision) {
        const { current, partial } = await versions(db, task);
        if (
          task.options.workflow !== "conversation" ||
          !isTerminal(task.status) ||
          turn.intent !== "edit" ||
          turn.attachment ||
          turn.approvedPlanId ||
          queue ||
          origin ||
          partial ||
          !current?.files.length ||
          current.id !== turn.publicationRevision
        )
          throw new StoreError(
            "conflict",
            "Review the current draft before requesting publication.",
          );
      }
      await this.bindAnalystSession(db, task, analystSessionId);
      if (task.status === "queued" || task.status === "running") {
        // Guidance for the turn in progress. The worker picks it up while it runs;
        // the row lock orders this against the run finishing, so a message that
        // lands just after the last look is still found (see requeueForMessages).
        if (fix) conflict();
        if (!queue && (turn?.model || turn?.effort))
          throw new StoreError(
            "conflict",
            "Queue the message to change model or thinking on the next turn.",
          );
        if (
          turn &&
          (turn.intent !== parseState(task.state).intent || turn.attachment || turn.approvedPlanId)
        )
          throw new StoreError(
            "conflict",
            "Finish the current turn before changing modes, attaching context or approving a plan.",
          );
        await this.insertEvent(db, taskId, queue ? "message.queued" : "user.message", {
          text,
          ...(!queue && { steer: true }),
          requestId: key,
          ...metadata,
        });
        return mapTask(task);
      }
      const attachment =
        turn?.attachment?.kind === "uploads"
          ? await claimUploads(
              db,
              task.requester_id,
              turn.attachment.ids,
              imageModels.includes(turn.model ?? task.options.model ?? ""),
            )
          : turn?.attachment;
      const state = task.options.workflow === "conversation" ? parseState(task.state) : undefined;
      if (state && (turn || state.intent)) {
        const plan = state.implementationPlan;
        if (turn?.approvedPlanId) {
          const { current, partial } = await versions(db, task);
          if (
            task.status !== "completed" ||
            !plan ||
            plan.id !== turn.approvedPlanId ||
            plan.turn !== state.turn ||
            plan.sha !== state.baseSha ||
            partial ||
            plan.draftRevision !== current?.id ||
            plan.digest !== current?.digest
          )
            throw new StoreError(
              "conflict",
              "The plan or draft changed. Request a fresh plan before implementing.",
            );
          plan.selectedOnTurn = state.turn + 1;
        }
        delete state.reviewFix;
        if (fix) {
          const { pin } = fix.input;
          const { current, partial } = await versions(db, task);
          const repo = ensureScope(
            task,
            task.repo_id ? await this.getAccessibleRepo(fix.user, task.repo_id, db) : null,
            current,
          );
          const published = (await latest(db, task, true))?.receipt;
          if (
            partial ||
            repo.readOnly ||
            repo.scmProvider !== "gitlab" ||
            repo.slug !== fix.slug ||
            !state.pinnedConversation ||
            state.baseSha !== pin.head ||
            state.baseBranch !== pin.source ||
            published?.base.provider !== "gitlab" ||
            published.actor !== fix.user ||
            published.commit !== pin.head ||
            published.branch !== pin.source ||
            published.target !== pin.target ||
            published.link?.url !== fix.url ||
            published.link.number !== pin.iid
          )
            throw new StoreError(
              "conflict",
              "Check the linked chat, draft and published head before requesting a fix.",
            );
          state.reviewFix = { ...fix, turn: state.turn + 1 };
        }
        state.intent = turn?.intent ?? "ask";
        state.autoSelect = turn?.autoSelect;
        state.approvedPlanId = turn?.approvedPlanId;
        state.publicationRevision = turn?.publicationRevision;
        state.createRequest = turn?.publicationRevision ? turn.createRequest : undefined;
        state.attachment = attachment;
        await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [taskId, toJson(state)]);
      }
      return this.followUp(db, taskId, text, "manual", key, metadata, attachment);
    });
  }

  // The task lock serializes individual actions with delivery. The batch
  // event closes the stack independently of the agent's steering cursor.
  private async pendingMessages(db: Queryable, taskId: string) {
    const { rows } = await db.query<{
      seq: string;
      payload: Pick<MessageTurn, "model" | "effort"> & { text: string; previousModel?: string };
    }>(
      `SELECT q.seq, q.payload || COALESCE((
         SELECT jsonb_build_object('text', e.payload->>'text')
         FROM task_events e WHERE e.task_id=q.task_id AND e.type='message.edited'
           AND e.seq > q.seq AND e.payload->>'queuedSeq'=q.seq::text
         ORDER BY e.seq DESC LIMIT 1
       ), '{}'::jsonb) AS payload FROM task_events q
       WHERE q.task_id=$1 AND q.type='message.queued' AND q.seq > COALESCE((
         SELECT max(seq) FROM task_events WHERE task_id=$1 AND
           (type='task.cancelled' OR (type='user.message' AND payload ? 'queuedCount'))
       ), 0) AND NOT EXISTS (
         SELECT 1 FROM task_events WHERE task_id=$1 AND seq > q.seq
           AND type IN ('message.removed','user.message') AND payload->>'queuedSeq'=q.seq::text
       ) ORDER BY q.seq`,
      [taskId],
    );
    return rows;
  }

  async actOnQueuedMessage(
    taskId: string,
    input: QueuedMessageAction,
    analystSessionId?: string,
  ): Promise<Task> {
    const { seq, action } = input;
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
      await unlocked(db, task, true);
      if (
        isTerminal(task.status) ||
        task.cancel_requested ||
        (action === "steer" && task.status === "awaiting_input")
      )
        throw new StoreError("conflict", "The task is no longer accepting this action.");
      const message = (await this.pendingMessages(db, taskId)).find(
        (row) => Number(row.seq) === seq,
      );
      if (!message) throw new StoreError("conflict", "This message is no longer queued.");
      if (action !== "remove") await this.bindAnalystSession(db, task, analystSessionId);
      if (action === "edit")
        await this.insertEvent(db, taskId, "message.edited", { queuedSeq: seq, text: input.text });
      else if (action === "steer")
        await this.insertEvent(db, taskId, "user.message", {
          text: message.payload.text,
          steer: true,
          queuedSeq: seq,
        });
      else await this.insertEvent(db, taskId, "message.removed", { queuedSeq: seq });
      return mapTask(task);
    });
  }

  private async flushQueue(db: Queryable, taskId: string) {
    const rows = await this.pendingMessages(db, taskId);
    if (!rows.length) return;
    // A batch is one turn. Only the last explicit choices still in the queue count.
    const selected = rows.findLast((row) => row.payload.model)?.payload;
    const choice = {
      model: selected?.model,
      effort: rows.findLast((row) => row.payload.effort)?.payload.effort,
    };
    await this.insertEvent(db, taskId, "user.message", {
      text: rows.map((row) => row.payload.text).join("\n\n"),
      queuedCount: rows.length,
      previousModel: selected?.previousModel,
      ...choice,
    });
    return choice;
  }

  // The message and the requeue commit together: a worker can never pick the
  // task up without seeing what it was woken for.
  private async followUp(
    db: Queryable,
    taskId: string,
    text: string,
    source: FollowUpSource = "manual",
    requestId?: string,
    metadata?: Record<string, unknown> & Pick<MessageTurn, "model" | "effort">,
    attachment?: ChatAttachment,
  ): Promise<Task> {
    // A manual follow-up can win the lock before requeueForMessages.
    const queued = await this.flushQueue(db, taskId);
    await this.insertMessageEvent(
      db,
      taskId,
      "user.message",
      {
        text,
        requestId,
        ...metadata,
        ...(source === "automatic" && { source }),
      },
      attachment,
    );
    return this.requeue(db, taskId, source, {
      model: metadata?.model ?? queued?.model,
      effort: metadata?.effort ?? queued?.effort,
    });
  }

  async requeueForMessages(taskId: string, afterSeq: number): Promise<boolean> {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
      if (task.status !== "completed" && task.status !== "failed") return false;
      const choice = await this.flushQueue(db, taskId);
      const { rows } = await db.query(`SELECT 1 WHERE ${startsTurn("$1", "$2")}`, [
        taskId,
        afterSeq,
      ]);
      if (rows.length === 0) return false;
      await this.requeue(db, taskId, "manual", choice);
      return true;
    });
  }

  private async requeue(
    db: Queryable,
    taskId: string,
    source: FollowUpSource,
    choice?: Pick<MessageTurn, "model" | "effort">,
  ): Promise<Task> {
    const { rows } = await db.query<TaskRow>(
      `UPDATE tasks SET status = 'queued', error = NULL, finished_at = NULL,
                        cancel_requested = false, attempts = 0,
                        state = CASE WHEN ${SERVICE} THEN jsonb_set(
                          CASE WHEN state->>'pinnedConversation'='true' THEN state ELSE state || '{"baseBranch":null,"baseSha":null}'::jsonb END,
                          '{turn}', to_jsonb(coalesce((state->>'turn')::int,1)+1)) ELSE state END,
                        options = options || $2::jsonb,
                        locked_by = NULL, lease_expires_at = NULL, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [taskId, toJson({ followUpSource: source, ...choice })],
    );
    await this.insertEvent(db, taskId, "task.status", { status: "queued" });
    await this.notifyQueued(db);
    return mapTask(rows[0]!);
  }

  async requestCancel(taskId: string): Promise<Task> {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
      if (task.publication_id) {
        await this.publications(db, task).interrupted();
        const left = await this.lockTask(db, taskId);
        // A turn that pushed in the middle of its work would go on now. It was stopped too.
        return left.status === "queued" ? this.cancelTask(db, taskId) : mapTask(left);
      }
      if (isTerminal(task.status) && !recoveredClarification(task)) return mapTask(task);

      if (task.status === "running") {
        const { rows } = await db.query<TaskRow>(
          "UPDATE tasks SET cancel_requested = true, updated_at = now() WHERE id = $1 RETURNING *",
          [taskId],
        );
        await db.query("SELECT pg_notify('af_cancel', $1)", [taskId]);
        if (!task.cancel_requested) {
          await this.insertEvent(db, taskId, "task.log", { message: "Cancellation requested" });
        }
        return mapTask(rows[0]!);
      }

      return this.cancelTask(db, taskId);
    });
  }

  /**
   * A turn that ends without an answer still marks its messages as read. Save them
   * in the same transaction, with why the turn ended: the model's history is the only
   * thing the next turn sees, and "try again" means nothing without the request.
   */
  private async keepUnfinished(db: Queryable, task: TaskRow, reason: string, through?: number) {
    // A review keeps its own questions and answers.
    if (
      task.options.workflow !== "conversation" ||
      task.options.reviewOnly ||
      (await reviewTurn(db, task))
    )
      return;
    const saved = (
      await db.query<{ messages: unknown }>(
        "SELECT messages FROM task_transcripts WHERE task_id=$1 AND role='author'",
        [task.id],
      )
    ).rows[0]?.messages;
    const history: unknown[] = Array.isArray(saved) ? saved : [];
    const unread = await db.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM task_events
       WHERE task_id=$1 AND type='user.message' AND seq>$2 AND ($3::bigint IS NULL OR seq<=$3)
       ORDER BY seq`,
      [task.id, parseState(task.state).lastMessageSeq, through ?? null],
    );
    // Another agent's text is kept, labelled, but never as something the requester asked.
    const brief = task.parent_task_id
      ? agentMessageText({
          text: task.prompt,
          from: { kind: "parent", taskId: task.parent_task_id },
        })
      : undefined;
    const messages = [
      ...(history.length ? [] : [{ text: brief ?? task.prompt, own: !brief }]),
      ...unread.rows.map(({ payload }) => {
        const other = agentMessageSchema.safeParse(payload).data;
        return other
          ? { text: agentMessageText(other), own: false }
          : { text: typeof payload.text === "string" ? payload.text : "", own: true };
      }),
    ];
    const asked = messages.map((message) => message.text).join("\n\n");
    if (!asked.trim()) return;
    const mixed = messages.some((message) => !message.own);
    // The next turn reads the pinned revision and its sources from the last message.
    const last = history.at(-1);
    const { revision, citations } = (last && typeof last === "object" ? last : {}) as {
      revision?: unknown;
      citations?: unknown;
    };
    await this.saveTranscript(
      task.id,
      "author",
      [
        ...history,
        {
          role: "user",
          content: asked,
          ...(mixed && {
            own: messages
              .filter((message) => message.own)
              .map((message) => message.text)
              .join("\n\n"),
          }),
        },
        {
          role: "assistant",
          content: `[This turn ended without an answer. ${reason} The request above was not completed.]`,
          unfinished: true,
          revision,
          citations,
        },
      ],
      db,
    );
  }

  private async cancelTask(
    db: Queryable,
    taskId: string,
    reason = "cancelled by request",
  ): Promise<Task> {
    const current = await db.query<TaskRow>("SELECT * FROM tasks WHERE id=$1", [taskId]);
    if (current.rows[0]) {
      await this.keepUnfinished(
        db,
        current.rows[0],
        "The user stopped it. Do not continue it unless they ask.",
      );
      await this.leaveReport(
        db,
        current.rows[0],
        "cancelled",
        "This sub-agent was stopped before it finished. It left no result for this turn.",
      );
    }
    const pending = await db.query<ExecutionRow>(
      "SELECT e.* FROM conversation_executions e JOIN tasks t ON e.id=t.execution_id WHERE t.id=$1",
      [taskId],
    );
    if (pending.rows[0])
      await this.closeExecution(db, pending.rows[0], failedExecution("cancelled"), true);
    await db.query(
      "UPDATE input_requests SET status = 'cancelled' WHERE task_id = $1 AND status = 'pending'",
      [taskId],
    );
    const { rows } = await db.query<TaskRow>(
      `UPDATE tasks SET status = 'cancelled', execution_id=NULL,
        state=CASE WHEN ${SERVICE} THEN jsonb_set(CASE WHEN state IS NULL OR state='{}' THEN $2::jsonb ELSE state - 'attachment' - 'approvedPlanId' - 'publicationRevision' - 'reviewFix' END,'{lastMessageSeq}',
         to_jsonb(coalesce((SELECT max(seq) FROM task_events WHERE task_id=$1 AND type='user.message'),0))) ELSE state END,
        warm_granted = false, cancel_requested = false, finished_at = now(), updated_at = now(),
                          locked_by = NULL, lease_expires_at = NULL
         WHERE id = $1 RETURNING *`,
      [taskId, toJson(initialState())],
    );
    await this.interruptedDraft(db, rows[0]!);
    await this.insertEvent(db, taskId, "task.cancelled", { reason });
    return mapTask(rows[0]!);
  }

  async setArchived(taskId: string, archived: boolean): Promise<Task> {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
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

  async deleteTask(taskId: string): Promise<void> {
    await this.tx(async (db) => {
      // Take the submission lock first so simultaneous sibling deletions and
      // retries cannot move or recreate a group behind one another.
      await db.query(
        `SELECT u.id FROM users u JOIN tasks t ON t.requester_id=u.id
         WHERE t.id=$1 AND t.options?'environmentThreads' FOR UPDATE OF u`,
        [taskId],
      );
      const task = await this.lockTask(db, taskId);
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
      if (task.options.environmentThreads) {
        // Keep the request ID reserved while any sibling survives. A retry
        // cannot be redirected to a different working repository.
        await db.query(
          `UPDATE task_submissions SET task_id=remaining.id, fingerprint='deleted-group-root'
           FROM (SELECT id FROM tasks WHERE requester_id=$1 AND id<>$2 AND id=ANY($3::uuid[]) LIMIT 1) remaining
           WHERE requester_id=$1 AND task_id=$2`,
          [task.requester_id, taskId, task.options.environmentThreads.map((t) => t.taskId)],
        );
      }
      // Events, questions, transcripts and the checkpoint go with it (ON DELETE CASCADE).
      await db.query("DELETE FROM tasks WHERE id = $1", [taskId]);
    });
  }

  // ---- Sub-agents ---------------------------------------------------------

  /** The sub-agents a chat started, oldest first, archived ones included. */
  async listAgents(parentId: string): Promise<Task[]> {
    const { rows } = await this.pool.query<TaskRow>(
      "SELECT * FROM tasks WHERE parent_task_id=$1 ORDER BY agent_ordinal, created_at",
      [parentId],
    );
    return rows.map(mapTask);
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

  /**
   * The requester's own latest words in a chat: what a turn started only by other agents
   * answers to. Null on a sub-agent the requester never wrote to.
   */
  async lastRequesterMessage(taskId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ text: string | null }>(
      `SELECT payload->>'text' AS text FROM task_events
       WHERE task_id=$1 AND type='user.message' AND NOT payload ? 'from'
       ORDER BY seq DESC LIMIT 1`,
      [taskId],
    );
    if (rows[0]) return rows[0].text ?? "";
    const task = await this.getTask(taskId);
    return task && !task.agent ? task.prompt : null;
  }

  /**
   * What the requester typed since the chat was last published or stopped, oldest first, up to
   * the message the running turn has read. Other agents' messages are never part of it.
   */
  async standingMessages(taskId: string, through: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ text: string }>(
      `WITH since AS (
         SELECT coalesce(max(seq),0) AS seq FROM task_events
         WHERE task_id=$1 AND type IN ('publication','task.cancelled')
       )
       SELECT text FROM (
         SELECT 0 AS seq, t.prompt AS text FROM tasks t, since
         WHERE t.id=$1 AND t.parent_task_id IS NULL AND since.seq=0
         UNION ALL
         SELECT e.seq, e.payload->>'text' FROM task_events e, since
         WHERE e.task_id=$1 AND e.type='user.message' AND NOT e.payload ? 'from'
           AND e.seq>since.seq AND e.seq<=$2
       ) said WHERE text<>'' ORDER BY seq`,
      [taskId, through],
    );
    return rows.map((row) => row.text);
  }

  /**
   * What a chat's agent sent other agents, oldest first: a sub-agent's messages to its
   * parent, or a parent's briefs and messages to its sub-agents. Read from where they
   * arrived, so a turn that failed or was stopped after sending one still counts.
   */
  async sentMessages(taskId: string): Promise<SentMessage[]> {
    const { rows } = await this.pool.query<SentMessage>(
      `SELECT "to", text FROM (
         SELECT $2 AS "to", e.payload->>'text' AS text, e.seq
         FROM tasks t JOIN task_events e ON e.task_id=t.parent_task_id
         WHERE t.id=$1 AND e.type='user.message' AND NOT e.payload ? 'report'
           AND e.payload->'from'->>'kind'='agent' AND e.payload->'from'->>'taskId'=$1::text
         UNION ALL
         SELECT c.agent_name, CASE WHEN e.type='task.created' THEN c.prompt ELSE e.payload->>'text' END, e.seq
         FROM tasks c JOIN task_events e ON e.task_id=c.id
         WHERE c.parent_task_id=$1 AND e.type IN ('task.created','user.message')
           AND e.payload->'from'->>'kind'='parent'
         ORDER BY seq DESC LIMIT $3
       ) sent ORDER BY seq`,
      [taskId, MAIN_AGENT, sentRecord.messages],
    );
    return rows;
  }

  /**
   * Start a sub-agent for a running turn, fenced by that turn's lease like its other
   * writes. The sub-agent copies the parent's repositories, pinned revisions and draft as
   * they are now, and from there keeps a draft of its own. A name is taken for good: a
   * second start with it is refused.
   */
  async spawnAgent(
    parentId: string,
    workerId: string,
    input: {
      name: string;
      brief: string;
      model?: string;
      effort?: Effort;
      intent: "ask" | "edit";
      edits: boolean;
      maxActive: number;
    },
  ): Promise<
    | { agent: Task }
    | { refused: "exists"; existing: Task }
    | { refused: "lease" | "nested" | "active" | "total" }
  > {
    try {
      return await this.tx(async (db) => {
        const { rows } = await db.query<TaskRow>(
          `SELECT * FROM tasks
           WHERE id=$1 AND ${INFERENCE} AND status='running' AND locked_by=$2
             AND lease_expires_at > clock_timestamp() AND NOT cancel_requested FOR UPDATE`,
          [parentId, workerId],
        );
        const parent = rows[0];
        if (!parent) return { refused: "lease" as const };
        if (parent.parent_task_id) return { refused: "nested" as const };
        const siblings = (
          await db.query<TaskRow>("SELECT * FROM tasks WHERE parent_task_id=$1", [parentId])
        ).rows;
        const existing = siblings.find(
          (row) => row.agent_name?.toLowerCase() === input.name.toLowerCase(),
        );
        if (existing) return { refused: "exists" as const, existing: mapTask(existing) };
        if (siblings.length >= subagentLimits.total) return { refused: "total" as const };
        if (siblings.filter((row) => !isTerminal(row.status)).length >= input.maxActive)
          return { refused: "active" as const };
        const from = parseState(parent.state);
        const state: PipelineState = {
          ...initialState(),
          hasOpeningTitle: true,
          intent: input.intent,
          // The same commit the parent reads, so both describe the same code.
          ...(from.baseSha && {
            baseBranch: from.baseBranch,
            baseSha: from.baseSha,
            pinnedConversation: from.pinnedConversation,
            pinnedSlug: from.pinnedSlug,
            pinnedProvider: from.pinnedProvider,
          }),
        };
        const { contextRepos, baseBranch } = parent.options;
        const model = input.model ?? parent.options.model;
        const effort = input.effort ?? parent.options.effort;
        const created = await db.query<TaskRow>(
          `INSERT INTO tasks (requester_id, prompt, title, options, tla_id, repo_id, state,
             project_id, environment, workspace_route, parent_task_id, agent_name, agent_ordinal)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
          [
            parent.requester_id,
            input.brief,
            input.name,
            JSON.stringify({
              workflow: "conversation",
              startSource: "manual",
              ...(model && { model }),
              ...(effort && { effort }),
              ...(contextRepos && { contextRepos }),
              ...(baseBranch !== undefined && { baseBranch }),
              delegation: { intent: input.intent, edits: input.edits },
            }),
            parent.tla_id,
            parent.repo_id,
            toJson(state),
            parent.project_id,
            toJson(parent.environment ?? undefined),
            toJson(parent.workspace_route),
            parentId,
            input.name,
            Math.max(-1, ...siblings.map((row) => row.agent_ordinal ?? 0)) + 1,
          ],
        );
        const agent = created.rows[0]!;
        await inherit(db, parent, agent);
        await this.insertEvent(db, agent.id, "task.created", {
          title: input.name,
          intent: input.intent,
          from: { kind: "parent", taskId: parentId },
        });
        await this.notifyQueued(db);
        return { agent: mapTask(agent) };
      });
    } catch (error) {
      // Names are compared by the database too, which may fold a letter this process did not.
      if (pgCode(error) !== "23505") throw error;
      const existing = (await this.listAgents(parentId)).find(
        (agent) => agent.agent?.name.toLowerCase() === input.name.toLowerCase(),
      );
      return existing ? { refused: "exists", existing } : { refused: "total" };
    }
  }

  /**
   * A message from a chat's agent to one of its sub-agents. A working sub-agent reads it
   * at its next step. An idle one starts a turn with the permissions it was started with.
   */
  async messageAgent(
    parentId: string,
    workerId: string,
    name: string,
    text: string,
  ): Promise<
    | { agent: Task; started: boolean }
    | { refused: "lease" | "unknown" | "stopping" | "closed" | "publishing" }
  > {
    return this.tx(async (db) => {
      // Parent first, then the sub-agent: the order every path that holds both uses.
      const turn = await db.query(
        `SELECT 1 FROM tasks
         WHERE id=$1 AND status='running' AND locked_by=$2
           AND lease_expires_at > clock_timestamp() AND NOT cancel_requested FOR UPDATE`,
        [parentId, workerId],
      );
      if (!turn.rowCount) return { refused: "lease" as const };
      const { rows } = await db.query<TaskRow>(
        "SELECT * FROM tasks WHERE parent_task_id=$1 AND lower(agent_name)=lower($2) FOR UPDATE",
        [parentId, name],
      );
      const agent = rows[0];
      if (!agent) return { refused: "unknown" as const };
      if (agent.archived_at) return { refused: "closed" as const };
      if (agent.cancel_requested || agent.status === "awaiting_input")
        return { refused: "stopping" as const };
      const from = { kind: "parent", taskId: parentId };
      if (agent.status === "queued" || agent.status === "running") {
        await this.insertEvent(db, agent.id, "user.message", { text, steer: true, from });
        return { agent: mapTask(agent), started: false };
      }
      try {
        await unlocked(db, agent);
      } catch (error) {
        if (error instanceof StoreError) return { refused: "publishing" as const };
        throw error;
      }
      // Whatever the requester chose here since, the parent's word carries only its own grant.
      const state = parseState(agent.state);
      state.intent = agent.options.delegation?.intent ?? "ask";
      state.autoSelect = undefined;
      state.approvedPlanId = undefined;
      state.publicationRevision = undefined;
      state.createRequest = undefined;
      state.attachment = undefined;
      delete state.reviewFix;
      await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [agent.id, toJson(state)]);
      return {
        agent: await this.followUp(db, agent.id, text, "manual", undefined, { from }),
        started: true,
      };
    });
  }

  /**
   * A message from a sub-agent's running turn to the chat that started it: a question, or
   * something it only passes on. Either starts a resting parent. False: that chat is gone, or the turn no longer owns the sub-agent. The sub-agent's row is read
   * without a lock, since a parent's lock always comes first.
   */
  async messageParent(
    agentId: string,
    workerId: string,
    text: string,
    question: boolean,
  ): Promise<boolean> {
    const owned = await this.pool.query<TaskRow>(
      `SELECT * FROM tasks
       WHERE id=$1 AND status='running' AND locked_by=$2
         AND lease_expires_at > clock_timestamp() AND NOT cancel_requested`,
      [agentId, workerId],
    );
    const agent = owned.rows[0] && mapTask(owned.rows[0]).agent;
    if (!agent) return false;
    return this.tx(async (db) => {
      const { rows } = await db.query<TaskRow>("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [
        agent.parentId,
      ]);
      const parent = rows[0];
      if (!parent) return false;
      await this.insertEvent(db, parent.id, "user.message", {
        text,
        from: { kind: "agent", taskId: agentId, name: agent.name, ordinal: agent.ordinal },
        ...(!question && { note: true }),
      });
      await this.wakeForAgents(db, parent);
      return true;
    });
  }

  /**
   * A sub-agent's turn ended. Leave what the parent should hear on the sub-agent's own
   * row, in the transaction that ends the turn. The parent's row is not touched here:
   * deliverAgentReports hands it over, locking the parent first.
   */
  private async leaveReport(
    db: Queryable,
    task: TaskRow,
    outcome: AgentReport["outcome"],
    text: string,
    through?: number,
  ) {
    if (!task.parent_task_id) return;
    const state = parseState(task.state);
    // The requester drove this turn when none of its messages came from the parent.
    const { rows } = await db.query<{ delegated: boolean | null }>(
      `SELECT bool_or(payload ? 'from') AS delegated FROM task_events
       WHERE task_id=$1 AND type='user.message' AND seq>$2 AND ($3::bigint IS NULL OR seq<=$3)`,
      [task.id, state.lastMessageSeq, through ?? null],
    );
    const report: AgentReport = {
      turn: state.turn,
      outcome,
      text:
        text.length > subagentLimits.report
          ? text.slice(0, subagentLimits.report) +
            "\n\n[The report was cut here. The rest is in the sub-agent's own chat.]"
          : text,
      wake: state.turn === 1 || rows[0]?.delegated === true,
    };
    await db.query("UPDATE tasks SET agent_report=$2 WHERE id=$1", [task.id, toJson(report)]);
    await this.notifyQueued(db);
  }

  /**
   * Hand finished sub-agents' reports to their parents, and start a parent that was only
   * waiting for them. Each report moves in its own transaction, which locks the parent
   * before the sub-agent: the same order as archiving or deleting a parent.
   */
  async deliverAgentReports(limit = 50): Promise<number> {
    const pending = await this.pool.query<{ id: string; parent_task_id: string }>(
      `SELECT id, parent_task_id FROM tasks WHERE agent_report IS NOT NULL
       ORDER BY updated_at LIMIT $1`,
      [limit],
    );
    let delivered = 0;
    for (const { id, parent_task_id } of pending.rows) {
      delivered += await this.tx(async (db) => {
        const parent = (
          await db.query<TaskRow>("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [parent_task_id])
        ).rows[0];
        // Another replica may have delivered it since the look above.
        const agent = (
          await db.query<TaskRow>(
            "SELECT * FROM tasks WHERE id=$1 AND agent_report IS NOT NULL FOR UPDATE",
            [id],
          )
        ).rows[0];
        if (!parent || !agent?.agent_report) return 0;
        const { text, outcome, turn, wake } = agent.agent_report;
        await db.query("UPDATE tasks SET agent_report=NULL WHERE id=$1", [id]);
        await this.insertEvent(db, parent.id, "user.message", {
          text,
          from: {
            kind: "agent",
            taskId: agent.id,
            name: agent.agent_name,
            ordinal: agent.agent_ordinal ?? 0,
          },
          report: { outcome, turn },
          ...(!wake && { quiet: true }),
        });
        await this.wakeForAgents(db, parent);
        return 1;
      });
    }
    return delivered;
  }

  /**
   * Start a turn for messages from sub-agents that the chat has not read. Only a chat whose
   * last turn ended normally is started: after a stop or a failure the messages wait for
   * the requester. A bound on agent messages since the requester last wrote ends any loop.
   */
  private async wakeForAgents(db: Queryable, task: TaskRow): Promise<boolean> {
    if (
      task.status !== "completed" ||
      task.archived_at ||
      task.options.workflow !== "conversation" ||
      task.options.reviewOnly
    )
      return false;
    const { rows } = await db.query(
      `SELECT 1 WHERE ${startsTurn("$1", "$2")} AND (
         SELECT count(*) FROM task_events b
         WHERE b.task_id=$1 AND b.type='user.message' AND b.payload ? 'from' AND b.seq > COALESCE((
           SELECT max(r.seq) FROM task_events r
           WHERE r.task_id=$1 AND r.type='user.message' AND NOT r.payload ? 'from'), 0)
       ) <= $3`,
      [task.id, parseState(task.state).lastMessageSeq, subagentLimits.messages],
    );
    if (!rows.length) return false;
    try {
      await unlocked(db, task);
    } catch (error) {
      if (error instanceof StoreError) return false;
      throw error;
    }
    await this.requeue(db, task.id, "manual");
    return true;
  }

  // ---- Work queue ---------------------------------------------------------

  private async draftEvent(
    db: Queryable,
    taskId: string,
    turn: number,
    phase: DraftEvent["phase"],
    revision: string | null,
    extra: Partial<DraftEvent> = {},
  ) {
    await this.insertEvent(db, taskId, "draft", {
      ...extra,
      turn,
      messageId: "answer-" + turn,
      phase,
      revision,
    });
  }

  /** What the running turn edited where the chat works becomes that repository's saved draft. */
  private async saveTurnDraft(db: Queryable, task: TaskRow, id: string) {
    const start = Date.now();
    const { turn } = parseState(task.state);
    const { current, partial } = await versions(db, task, turn);
    if (
      !partial ||
      partial.id !== id ||
      partial.turn !== turn ||
      partial.parent !== (current?.id ?? null)
    )
      conflict();
    const repo = ensureScope(
      task,
      task.repo_id ? await this.getAccessibleRepo(task.requester_id, task.repo_id, db) : null,
      partial,
    );
    if (repo.readOnly) conflict();
    validateContent(partial.base, partial);
    await db.query(
      "UPDATE private_drafts SET completed_at=clock_timestamp() WHERE task_id=$1 AND id=$2 AND completed_at IS NULL",
      [task.id, partial.id],
    );
    await this.draftEvent(db, task.id, turn, "stale", partial.id);
    await this.draftEvent(db, task.id, turn, "saved", partial.id, {
      persistenceMs: Date.now() - start,
    });
  }

  private async interruptedDraft(db: Queryable, task: DraftScope) {
    const { partial } = await versions(db, task);
    if (partial) await this.draftEvent(db, task.id, partial.turn, "partial", partial.id);
  }

  private publications(db: Queryable, task: TaskRow) {
    return new Publications(db, task, this.insertEvent.bind(this), async () => ({
      repo: task.repo_id ? await this.getAccessibleRepo(task.requester_id, task.repo_id, db) : null,
      tla: task.tla_id ? await this.getTla(task.tla_id, db) : null,
    }));
  }
  async submitPublication(taskId: string, user: string, input: PublicationAction) {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
      if (
        task.requester_id !== user ||
        task.options.workflow !== "conversation" ||
        !supportsWorkspaceRoute(undefined, task.workspace_route) ||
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
      await this.publications(
        db,
        elsewhere ? await this.moveWork(db, task, rows[0]!.repo_id) : task,
      ).submit(input);
    });
  }
  async publicationUpdate(
    taskId: string,
    worker: string,
    lease: string,
    change: PublicationUpdate,
  ) {
    return this.tx(async (db) => {
      const task = await this.lockTask(db, taskId);
      return (
        !!task.publication_id &&
        supportsWorkspaceRoute(undefined, task.workspace_route) &&
        this.publications(db, task).update(worker, lease, change)
      );
    });
  }

  pushedTo(taskId: string, repoId: string): Promise<boolean> {
    return pushedTo(this.pool, taskId, repoId);
  }

  /**
   * Keeps what a finished turn proposed, and says it at the end of its answer: the requester
   * reads it in the chat like anything else, and the agent does it once they say so.
   */
  private async propose(
    db: Queryable,
    taskId: string,
    turn: number,
    { jira, replies }: { jira?: JiraProposals | undefined; replies?: RequestReplies | undefined },
  ) {
    const shown: Proposed[] = [];
    if (jira?.writes.length) {
      await saveProposals(db, taskId, turn, { ...jira, plugin: "jira" });
      shown.push(...jira.writes);
    }
    if (replies?.writes.length) {
      const { provider, site, writes } = replies;
      // A code host is reached with the requester's own sign-in, whichever it is by then.
      const to = { plugin: provider, connectionId: provider, site };
      await saveProposals(db, taskId, turn, { ...to, writes });
      shown.push(...writes);
    }
    const skill = (await new SkillDrafts(db).latest(taskId, turn)) ?? undefined;
    if (skill) shown.push({ action: "skill", ...skill });
    return { text: shown.map(proposalText).join("\n\n"), offer: proposalOffer(shown) };
  }

  pushedRequests(userId: string) {
    return pushedRequests(this.pool, userId);
  }

  /** The branch a chat last published where it works now, or null while that is private. */
  async publishedBranch(taskId: string): Promise<string | null> {
    const { rows } = await this.pool.query<DraftScope>("SELECT id,repo_id FROM tasks WHERE id=$1", [
      taskId,
    ]);
    return (rows[0] && (await latest(this.pool, rows[0], true))?.receipt.branch) ?? null;
  }

  /** The draft of the repository the chat works in, or of another one it holds. */
  async taskDraft(
    taskId: string,
    user: string,
    headSha: string | null,
    action?: DraftAction,
    repoId?: string,
  ) {
    return this.tx(async (db) => {
      const row = await this.lockTask(db, taskId);
      if (row.requester_id !== user || !row.repo_id || (action && row.options.setupEnvironment))
        conflict();
      const task = repoId ? await this.workingElsewhere(db, row, repoId) : row;
      if (!task?.repo_id) conflict();
      const repo = ensureScope(task, await this.getAccessibleRepo(user, task.repo_id, db));
      if (action) {
        await unlocked(db, task);
        const changed = await lifecycle(db, task, repo, action);
        if (changed) {
          const { turn } = parseState(task.state);
          if (action.action !== "drop")
            await this.draftEvent(db, taskId, turn, "stale", changed.revision);
          await this.draftEvent(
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
      projection.repositories = await this.chatChanges(db, row);
      return projection;
    });
  }

  /** What a chat with several repositories changed in each, the one it works in first. */
  private async chatChanges(db: Queryable, task: TaskRow): Promise<TaskChanges["repositories"]> {
    const { repo_id: repoId, options } = task;
    if (!repoId || !options.contextRepos?.length || options.setupEnvironment) return;
    const working = await this.getAccessibleRepo(task.requester_id, repoId, db);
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
  async draftRepository(taskId: string, revision: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ repo_id: string }>(
      "SELECT repo_id FROM private_drafts WHERE task_id=$1 AND id=$2",
      [taskId, revision],
    );
    return rows[0]?.repo_id ?? null;
  }

  citedDraft(taskId: string, revision: string) {
    return savedRevision(this.pool, taskId, revision);
  }

  async workingDraft(task: Task) {
    const { turn, baseSha, pinnedSlug, pinnedProvider } = parseState(task.state);
    const { active, partial } = await versions(
      this.pool,
      { id: task.id, repo_id: task.repoId },
      turn,
    );
    const repo = task.repoId ? await this.getAccessibleRepo(task.requesterId, task.repoId) : null;
    if (pinnedSlug && (repo?.slug !== pinnedSlug || repo.scmProvider !== pinnedProvider))
      conflict();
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
          this.getAccessibleRepo(task.requesterId, source.id),
          versions(this.pool, { id: task.id, repo_id: source.id }),
        ]);
        return {
          id: source.id,
          readOnly: other?.readOnly !== false,
          ...(current?.base.sha === source.revision.sha &&
            current.files.length && { draft: validateContent(current.base, current) }),
        };
      }),
    );
    return {
      repo,
      draft,
      others,
      start: task.agent ? await inherited(this.pool, task.id, baseSha) : undefined,
      recovery: Boolean(partial && partial.turn !== turn),
      attempt: partial?.turn === turn,
      diff: async (which: number | null) => {
        if (!draft) return [];
        if (which === null) return draftDiff(draft.files);
        const row =
          which === 0
            ? active
            : (
                await this.pool.query<typeof active & object>(
                  "SELECT * FROM private_drafts WHERE task_id=$1 AND repo_id=$3 AND turn=$2 AND action='edit' AND completed_at IS NOT NULL ORDER BY seq DESC LIMIT 1",
                  [task.id, which, task.repoId],
                )
              ).rows[0];
        if (!row) return [];
        return draftDiff(
          validateContent(row.base, row).files,
          (await savedRevision(this.pool, task.id, row.parent))?.files,
        );
      },
    };
  }

  async executionContext(taskId: string, turn: number) {
    const { rows } = await this.pool.query<ExecutionRow & { elsewhere: string | null }>(
      `SELECT e.*, (SELECT a.key||'/'||r.name FROM tasks t, repos r JOIN tlas a ON a.id=r.tla_id
         WHERE t.id=e.task_id AND r.id=e.repo_id AND t.repo_id IS DISTINCT FROM e.repo_id) AS elsewhere
       FROM conversation_executions e
       WHERE e.task_id=$1 AND e.completed_at IS NOT NULL ORDER BY e.created_at DESC LIMIT 14`,
      [taskId],
    );
    const command = rows[0]?.turn === turn ? rows[0] : undefined;
    const pushed = await pushOf(this.pool, taskId, turn);
    const push = pushed && {
      toolCallId: pushed.resumes.toolCallId,
      receipt: pushed.receipt,
      completedAt: Date.parse(pushed.receipt.updatedAt),
    };
    // The turn goes on from whichever it stopped for last.
    const checkpoint =
      push && push.completedAt > (command?.completed_at.getTime() ?? 0)
        ? pushed.resumes.checkpoint
        : command?.checkpoint;
    const receipts: ExecutionReceipt[] = rows.reverse().map((row) => ({
      edit: row.checkpoint.edit,
      baseline: row.checkpoint.baseline,
      digest: row.checkpoint.digest,
      draftRevision: row.checkpoint.draftRevision,
      turn: row.turn,
      toolCallId: row.tool_call_id,
      operation: row.operation,
      revision: row.revision,
      result: row.result,
      completedAt: row.completed_at.getTime(),
      headSha: row.checkpoint.headSha,
      ...(row.elsewhere && { elsewhere: row.elsewhere }),
    }));
    return { checkpoint, receipts, push };
  }

  private async closeExecution(
    db: Queryable,
    row: ExecutionRow,
    result: ExecutionResult,
    cancel = false,
  ) {
    if (row.phase === "running" && (result.failure === "uncertain" || cancel)) {
      // A lost runner cannot send its final buffer. Keep the already accepted
      // evidence without inferring an exit status or a duration from the lease.
      const { rows } = await db.query<{ stream: "stdout" | "stderr"; text: string }>(
        `SELECT payload->>'stream' AS stream,payload->>'text' AS text FROM task_events
          WHERE task_id=$1 AND type='execution' AND payload->>'executionId'=$2
            AND payload->>'phase'='output' ORDER BY seq LIMIT 32`,
        [row.task_id, row.id],
      );
      for (const stream of ["stdout", "stderr"] as const) {
        if (!result[stream])
          result[stream] = rows
            .filter((r) => r.stream === stream)
            .map((r) => r.text)
            .join("")
            .slice(-8192)
            .replace(/\p{Cs}/gu, "�");
      }
      result.actualSha = row.revision.sha;
      result.truncated = true;
    }
    const phase = cancel
      ? "cancelled"
      : result.failure === "expired"
        ? "expired"
        : result.failure
          ? "failed"
          : "completed";
    await db.query(
      "UPDATE conversation_executions SET phase=$2,result=$3,checkpoint=checkpoint-'proposal',completed_at=clock_timestamp(),lease=NULL WHERE id=$1",
      [row.id, phase, toJson(result)],
    );
    const id = executionIdentity(row);
    if (result.failure && (row.checkpoint.edit || result.failure === "restore"))
      await this.draftEvent(
        db,
        row.task_id,
        row.turn,
        "failed",
        row.checkpoint.draftRevision ?? null,
        { executionId: row.id, toolCallId: row.tool_call_id },
      );
    await this.insertEvent(db, row.task_id, "execution", { ...id, phase, result });
    if (row.worker_id)
      await this.insertEvent(db, row.task_id, "execution", { ...id, phase: "released" });
    if (cancel) return;
    await db.query(
      "UPDATE tasks SET execution_id=NULL,status='queued',locked_by=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1",
      [row.task_id],
    );
    await this.notifyQueued(db);
  }

  private async executionRepo(db: Queryable, row: ExecutionRow) {
    const repo = await this.getAccessibleRepo(row.requester_id, row.repo_id, db);
    return repo?.slug === row.slug &&
      repo.scmProvider === row.revision.provider &&
      !(row.checkpoint.edit && repo.readOnly)
      ? repo
      : null;
  }

  async executionRequester(taskId: string, worker: string, lease: string) {
    const { rows } = await this.pool.query<ExecutionRow>(
      `SELECT e.* FROM tasks t JOIN conversation_executions e ON e.id=t.execution_id
     WHERE t.id=$1 AND ${MANAGED} AND e.worker_id=$2 AND e.lease=$3 AND t.lease_expires_at>clock_timestamp()
       AND NOT t.cancel_requested AND e.revision->>'provider'='gitlab'`,
      [taskId, worker, lease],
    );
    const row = rows[0];
    if (!row) {
      const pub = await this.pool.query<{ requester_id: string; repo_id: string; slug: string }>(
        `SELECT t.requester_id,t.repo_id,p.policy#>>'{repo,slug}' AS slug FROM tasks t JOIN private_publications p ON p.id=t.publication_id WHERE t.id=$1 AND ${MANAGED} AND p.worker_id=$2 AND t.locked_by='conversation:box:'||$3 AND t.lease_expires_at>clock_timestamp() AND p.receipt#>>'{base,provider}'='gitlab'`,
        [taskId, worker, lease],
      );
      const r = pub.rows[0];
      if (!r) return null;
      const repo = await this.getAccessibleRepo(r.requester_id, r.repo_id);
      return repo?.scmProvider === "gitlab" && !repo.readOnly && repo.slug === r.slug
        ? r.requester_id
        : null;
    }
    return row && (await this.executionRepo(this.pool, row)) ? row.requester_id : null;
  }

  async executionUpdate(taskId: string, worker: string, lease: string, change: ExecutionUpdate) {
    const update = executionUpdateSchema.parse(change);
    return this.tx(async (db) => {
      const { rows } = await db.query<ExecutionRow & { cancel_requested: boolean }>(
        `SELECT e.*,t.cancel_requested FROM tasks t JOIN conversation_executions e ON t.execution_id=e.id
      WHERE t.id=$1 AND ${MANAGED} AND e.worker_id=$2 AND e.lease=$3 AND t.status='running' AND
      t.locked_by='conversation:box:'||e.lease::text AND t.lease_expires_at>clock_timestamp() FOR UPDATE OF t`,
        [taskId, worker, lease],
      );
      const row = rows[0];
      if (!row) return "lost" as const;
      if (row.cancel_requested) {
        if (update.phase === "finish") await this.cancelTask(db, taskId);
        return "cancelled" as const;
      }
      const allowed = await this.executionRepo(db, row);
      if (!allowed && update.phase !== "finish") return "access" as const;
      const id = executionIdentity(row);
      if (update.phase === "heartbeat") {
        await db.query(
          "UPDATE tasks SET lease_expires_at=clock_timestamp()+interval '30 seconds' WHERE id=$1",
          [taskId],
        );
      } else if (update.phase === "finish") {
        const result = allowed ? update.result : failedExecution("access");
        if (result.setupFailure && result.failure !== "setup") return "lost" as const;
        if (row.phase !== "running") {
          // A preparation receipt never supplies command evidence.
          result.exitCode = null;
          result.durationMs = null;
          result.stdout = result.stderr = "";
          result.truncated = false;
        } else if (result.failure === "setup") return "lost" as const;
        result.stdout = sanitizeExecutionText(result.stdout);
        result.stderr = sanitizeExecutionText(result.stderr);
        if (result.actualSha && result.actualSha !== row.revision.sha) return "lost" as const;
        if (
          !result.failure &&
          (row.phase !== "running" || !result.actualSha || result.exitCode === null)
        )
          return "lost" as const;
        if (row.checkpoint.proposal && !result.failure) {
          if (update.captured !== row.checkpoint.proposal.digest || result.exitCode !== 0)
            return "lost" as const;
        }
        // An edit saves what the model proposed. A command saves what it left in
        // the checkout, on the same terms: a writable repository and an unmoved branch.
        const left =
          allowed &&
          !allowed.readOnly &&
          row.phase === "running" &&
          !row.checkpoint.edit &&
          !row.checkpoint.baseline &&
          row.checkpoint.headSha === row.revision.sha &&
          (!result.failure || result.failure === "timeout")
            ? update.draft
            : undefined;
        const saved = result.failure ? left : (row.checkpoint.proposal ?? left);
        if (saved) {
          const start = Date.now();
          await checkpointDraft(db, row, saved);
          await this.draftEvent(db, taskId, row.turn, "checkpoint", saved.id, {
            executionId: row.id,
            toolCallId: row.tool_call_id,
            persistenceMs: Date.now() - start,
          });
        } else if (update.draft) {
          // Nothing was saved, so the receipt must not say that anything was.
          delete result.changes;
        }
        await this.closeExecution(db, row, result);
      } else if (update.phase === "progress") {
        await this.draftEvent(
          db,
          taskId,
          row.turn,
          update.step,
          row.checkpoint.proposal?.id ?? row.checkpoint.draftRevision ?? null,
          { executionId: row.id, toolCallId: row.tool_call_id },
        );
      } else if (update.phase === "output") {
        if (row.phase !== "running") return "lost" as const;
        if (row.batch >= update.batch) return "ok" as const;
        await db.query("UPDATE conversation_executions SET batch=$2 WHERE id=$1", [
          row.id,
          update.batch,
        ]);
        await this.insertEvent(db, taskId, "execution", {
          ...id,
          phase: "output",
          text: sanitizeExecutionText(update.text) || "[redacted]",
          stream: update.stream,
        });
      } else {
        // A new workspace is checked out and set up. A kept one goes straight to the command.
        const valid = {
          checkout: ["provisioning"],
          setup: ["checkout", "setup"],
          reused: ["provisioning"],
          running: ["checkout", "setup", "reused"],
        };
        if (
          !valid[update.phase].includes(row.phase) ||
          (update.phase === "running" && update.actualSha !== row.revision.sha)
        )
          return "lost" as const;
        await db.query("UPDATE conversation_executions SET phase=$2 WHERE id=$1", [
          row.id,
          update.phase,
        ]);
        await this.insertEvent(db, taskId, "execution", { ...id, ...update });
      }
      return "ok" as const;
    });
  }

  /** Every streamed batch and the final checkpoint are fenced by this attempt's lease. */
  async writeConversation(
    taskId: string,
    workerId: string,
    update:
      | {
          kind: "execute";
          request: ExecutionRequest;
          checkpoint: ExecutionCheckpoint;
          headSha: string;
          slug: string;
        }
      | {
          kind: "draft";
          phase: "conflict" | "saving";
          headSha: string | null;
          revision: string | null;
        }
      | { kind: "review"; answer?: ReviewAnswer; usage?: ModelUsage }
      | { kind: "delta"; text: string }
      | { kind: "note"; text: string }
      | { kind: "context"; context: AgentContext }
      | { kind: "revision"; revision: RepositoryRevision; pin?: boolean; slug?: string }
      | { kind: "activity"; activity: RepositoryToolActivity }
      | { kind: "checklist"; checklist: Checklist }
      | {
          kind: "complete";
          through: number;
          saveDraft?: string;
          implementationPlan?: ImplementationPlan;
          promptSuggestion?: string;
          publicationOffer?: PublicationOffer;
          jiraProposals?: JiraProposals;
          requestReplies?: RequestReplies;
          workIn?: DiscoveryRepository;
          continueRequest?: string;
          chooseRepository?: true;
          messages: unknown;
          text: string;
          usage: ModelUsage;
          revision?: RepositoryRevision;
          citations?: FileCitation[];
          timing?: ConversationTiming;
        }
      | { kind: "failed"; through: number; reason?: string }
      | { kind: "shutdown" },
  ): Promise<boolean> {
    return this.tx(async (db) => {
      const { rows } = await db.query<TaskRow>(
        `SELECT * FROM tasks
        WHERE id=$1 AND ${INFERENCE} AND status='running' AND locked_by=$2
          AND lease_expires_at > clock_timestamp() FOR UPDATE`,
        [taskId, workerId],
      );
      const task = rows[0];
      if (!task) return false;
      if (task.cancel_requested) {
        await this.cancelTask(db, taskId);
        return false;
      }
      if (update.kind === "shutdown") {
        await db.query(
          `UPDATE tasks SET status='queued', locked_by=NULL, lease_expires_at=NULL,
          updated_at=now() WHERE id=$1`,
          [taskId],
        );
        await this.insertEvent(db, taskId, "task.status", { status: "queued" });
        await this.notifyQueued(db);
        return true;
      }
      const state = parseState(task.state);
      const messageId = "answer-" + state.turn;
      const review = await reviewTurn(db, task);
      if (review || task.options.reviewOnly || update.kind === "review") {
        if (!review || update.kind !== "review") conflict();
        const { answer, usage } = update;
        const error = answer ? null : "Could not finish the review. Refresh Reviews and try again.";
        if (answer)
          await db.query("UPDATE private_reviews SET answer=$3 WHERE task_id=$1 AND turn=$2", [
            taskId,
            state.turn,
            answer,
          ]);
        await db.query(
          `UPDATE tasks SET status=$2,error=$3,locked_by=NULL,lease_expires_at=NULL,
          updated_at=now(),finished_at=now() WHERE id=$1`,
          [taskId, answer ? "completed" : "failed", error],
        );
        if (answer)
          await this.insertEvent(db, taskId, "task.completed", {
            turn: state.turn,
            messageId,
            summary: "Conversation available in Reviews.",
            usage,
          });
        else await this.insertEvent(db, taskId, "task.failed", { error });
        return true;
      }
      if (update.kind === "context") {
        await this.insertEvent(db, taskId, "task.log", {
          kind: "agent.context",
          ...update.context,
        });
        return true;
      }
      if (update.kind === "draft") {
        await this.draftEvent(db, taskId, state.turn, update.phase, update.revision, {
          headSha: update.headSha,
        });
        return true;
      }
      if (update.kind === "execute") {
        if (task.options.setupEnvironment || (state.intent && state.intent !== "edit")) conflict();
        const { request, checkpoint, slug, headSha } = update;
        const repo =
          task.repo_id && (await this.getAccessibleRepo(task.requester_id, task.repo_id, db));
        if (
          !repo ||
          repo.slug !== slug ||
          repo.tlaId !== task.tla_id ||
          repo.scmProvider !== request.revision.provider ||
          state.baseSha !== request.revision.sha ||
          state.baseBranch !== request.revision.ref
        )
          throw new StoreError("conflict", "Repository access changed.");
        const { active, partial } = await versions(db, task, state.turn);
        if (
          active?.id !== request.draftRevision ||
          active?.digest !== request.digest ||
          Boolean(request.edit) !== Boolean(checkpoint.proposal)
        )
          conflict();
        if (request.baseline) {
          if (!active || request.edit) conflict();
          const failed = await db.query(
            `SELECT 1 FROM conversation_executions WHERE task_id=$1 AND turn=$2 AND operation=$3
            AND checkpoint->>'digest'=$4 AND NOT checkpoint?'baseline' AND completed_at IS NOT NULL
            AND NOT result?'failure' AND (result->>'exitCode')::int <> 0`,
            [taskId, state.turn, request.operation, active.digest],
          );
          if (!failed.rowCount) conflict();
        }
        if (request.edit) {
          if (
            !checkpoint.editAllowed ||
            repo.readOnly ||
            headSha !== request.revision.sha ||
            (partial && partial.turn !== state.turn)
          )
            conflict();
          editSchema.parse(request.edit);
          validateContent(request.revision, checkpoint.proposal!);
        }
        const { rows } = await db.query<ExecutionRow>(
          `INSERT INTO conversation_executions (task_id,turn,tool_call_id,requester_id,repo_id,slug,revision,operation,checkpoint,phase)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued') ON CONFLICT DO NOTHING RETURNING *`,
          [
            taskId,
            state.turn,
            request.toolCallId,
            task.requester_id,
            repo.id,
            slug,
            toJson(request.revision),
            toJson(commandSchema.parse(request.operation)),
            toJson({
              ...checkpoint,
              headSha,
              edit: request.edit,
              baseline: request.baseline,
              digest: active?.digest,
              draftRevision: active?.id,
            }),
          ],
        );
        const row = rows[0];
        if (!row) return false;
        await db.query(
          "UPDATE tasks SET status='queued',execution_id=$2,locked_by=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1",
          [taskId, row.id],
        );
        const id = executionIdentity(row);
        if (request.edit)
          await this.draftEvent(db, taskId, state.turn, "requested", checkpoint.proposal!.id, {
            executionId: row.id,
            toolCallId: row.tool_call_id,
            files: request.edit.edits.map(({ path, action }) => ({ path, action })),
          });
        await this.insertEvent(db, taskId, "execution", {
          ...id,
          phase: "requested",
          operation: request.operation,
          headSha,
          requestedMs: Math.max(0, Date.now() - checkpoint.startedAt),
        });
        await this.insertEvent(db, taskId, "execution", { ...id, phase: "queued" });
        await this.notifyQueued(db);
        return true;
      }
      if (update.kind === "revision") {
        // A replacement lease for the same turn resumes at the original commit.
        if (state.baseSha && state.baseSha !== update.revision.sha) return false;
        await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [
          taskId,
          toJson({
            ...state,
            ...(update.pin && {
              pinnedConversation: true,
              ...(update.slug && {
                pinnedSlug: update.slug,
                pinnedProvider: update.revision.provider,
              }),
            }),
            baseBranch: update.revision.ref,
            baseSha: update.revision.sha,
          }),
        ]);
        await this.insertEvent(db, taskId, "repo.resolved", {
          messageId,
          revision: update.revision,
        });
        return true;
      }
      if (update.kind === "activity") {
        await this.insertEvent(db, taskId, "agent.tool", {
          role: "author",
          messageId,
          ...update.activity,
        });
        return true;
      }
      if (update.kind === "checklist") {
        const checklist = checklistSchema.parse(update.checklist);
        // Kept with the turn too: a run that starts again has to go on from it.
        await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [
          taskId,
          toJson({ ...state, checklist: { ...checklist, turn: state.turn } }),
        ]);
        await this.insertEvent(db, taskId, "agent.checklist", {
          role: "author",
          messageId,
          ...checklist,
        });
        return true;
      }
      if (update.kind === "delta" || update.kind === "note") {
        await this.insertEvent(db, taskId, "agent.message", {
          role: "author",
          messageId,
          text: update.text,
          ...(update.kind === "note" && { note: true }),
        });
        return true;
      }
      if (update.kind === "complete" && update.implementationPlan) {
        const plan = update.implementationPlan;
        const { active } = await versions(db, task, state.turn);
        if (
          state.intent !== "plan" ||
          plan.turn !== state.turn ||
          plan.sha !== state.baseSha ||
          plan.draftRevision !== active?.id ||
          plan.digest !== active?.digest
        )
          conflict();
        state.implementationPlan = plan;
      }
      delete state.attachment;
      delete state.approvedPlanId;
      // Only a first push that nobody asked to open a request for ends in a preview.
      const publicationRevision =
        state.publicationRevision && (await needsPreview(db, task))
          ? state.publicationRevision
          : undefined;
      delete state.createRequest;
      delete state.publicationRevision;
      delete state.reviewFix;
      if (update.kind === "complete" && update.saveDraft)
        await this.saveTurnDraft(db, task, update.saveDraft);
      else await this.interruptedDraft(db, task);
      let publicationOffer: PublicationOffer | undefined;
      if (update.kind === "complete" && update.publicationOffer) {
        // An offer stands only for the draft this turn leaves current.
        const offer = update.publicationOffer;
        const { current, partial } = await versions(db, task);
        if (!partial && current?.id === offer.revision && current.digest === offer.digest)
          publicationOffer = offer;
      }
      const success = update.kind === "complete";
      const error = success
        ? null
        : publicationRevision
          ? "Could not prepare publication. Check the saved draft and repository access before retrying."
          : turnFailureMessage(update.reason);
      const proposed =
        update.kind === "complete"
          ? await this.propose(db, taskId, state.turn, {
              jira: update.jiraProposals,
              replies: update.requestReplies,
            })
          : undefined;
      const answer =
        update.kind === "complete"
          ? proposed?.text
            ? closeWith(update.text, proposed.text)
            : update.text
          : "";
      if (update.kind === "complete")
        await this.saveTranscript(
          taskId,
          "author",
          proposed?.text ? withAnswer(update.messages, answer) : update.messages,
          db,
        );
      else await this.keepUnfinished(db, task, turnFailureMessage(update.reason), update.through);
      await db.query(
        `UPDATE tasks SET status=$2, error=$3, state=$4, locked_by=NULL, lease_expires_at=NULL,
        updated_at=now(), finished_at=now() WHERE id=$1`,
        [
          taskId,
          success ? "completed" : "failed",
          error,
          toJson({ ...state, autoSelect: undefined, lastMessageSeq: update.through }),
        ],
      );
      if (update.kind === "complete")
        await this.insertEvent(db, taskId, "task.completed", {
          turn: state.turn,
          messageId,
          summary: answer,
          promptSuggestion: update.promptSuggestion,
          ...(proposed?.offer && { proposalOffer: proposed.offer }),
          workIn: update.workIn,
          continueRequest: update.continueRequest,
          chooseRepository: update.chooseRepository,
          usage: update.usage,
          revision: update.revision,
          citations: update.citations,
          timing: update.timing,
          implementationPlan: update.implementationPlan,
          publicationOffer: publicationRevision ? undefined : publicationOffer,
        });
      if (!success) await this.insertEvent(db, taskId, "task.failed", { error });
      await this.leaveReport(
        db,
        task,
        success ? "completed" : "failed",
        success ? answer : (error ?? ""),
        update.through,
      );
      // Ordered against postMessage by the same row lock. Never strand a late steering message.
      const choice = await this.flushQueue(db, taskId);
      const unread = await db.query(`SELECT 1 WHERE ${startsTurn("$1", "$2")}`, [
        taskId,
        update.through,
      ]);
      if (unread.rowCount) await this.requeue(db, taskId, "manual", choice);
      else if (publicationOffer && publicationRevision === publicationOffer.revision)
        await this.publications(db, await this.lockTask(db, taskId)).submit({
          action: "prepare",
          requestId: randomUUID(),
          revision: publicationOffer.revision,
          branch: "agent-factory/" + randomUUID().slice(0, 12),
          message: publicationOffer.message,
          request: publicationOffer.request,
        });
      return true;
    });
  }

  async claimNextTask(workerId: string, leaseMs: number, warm = false): Promise<Task | null> {
    return this.claim(workerId, leaseMs, warm);
  }

  async claimConversation(workerId: string, leaseMs: number, limit: number) {
    return this.claim(workerId, leaseMs, false, limit);
  }

  /**
   * Whether a chat turn could be claimed now. True right after a claim found nothing:
   * the turn's row was being written at that instant and the claim skipped it.
   */
  async conversationWaiting(limit: number): Promise<boolean> {
    const { rows } = await this.pool.query<{ waiting: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM tasks WHERE status='queued' AND NOT cancel_requested AND ${INFERENCE}
                        AND (warm_until IS NULL OR warm_until <= now()))
          AND (SELECT count(*) FROM tasks WHERE status='running' AND ${INFERENCE}) < $1 AS waiting`,
      [limit],
    );
    return rows[0]!.waiting;
  }

  async claimWork(workerId: string, leaseMs: number, limits: BoxLimits): Promise<WorkClaim | null> {
    const claim = await this.claim(workerId, leaseMs, false, undefined, limits);
    return claim
      ? {
          id: claim.id,
          execution: claim.execution,
          ...(claim.publication && { publication: claim.publication }),
        }
      : null;
  }
  private async claim(
    workerId: string,
    leaseMs: number,
    warm: boolean,
    conversationLimit?: number,
    limits?: BoxLimits,
  ): Promise<
    | (Task & {
        execution?: ExecutionClaim;
        publication?: PublicationClaim;
        privateReview?: ReviewRow | undefined;
        analystConnected?: boolean;
      })
    | null
  > {
    return this.tx(async (db) => {
      if (limits)
        await db.query("SELECT pg_advisory_xact_lock(726241, hashtext(current_schema()))");
      if (conversationLimit !== undefined) {
        // Across replicas, serialize only service slot allocation, never inference.
        await db.query("SELECT pg_advisory_xact_lock(726242, hashtext(current_schema()))");
        const active = await db.query<{ full: boolean }>(
          `SELECT count(*) >= $1 AS full FROM tasks WHERE status='running' AND ${INFERENCE}`,
          [conversationLimit],
        );
        if (active.rows[0]!.full) return null;
      }
      const { rows } = await db.query<TaskRow & { queue_ms: number; locked_by: string }>(
        `UPDATE tasks SET status = 'running', locked_by = CASE WHEN execution_id IS NOT NULL OR publication_id IS NOT NULL THEN 'conversation:box:'||gen_random_uuid()::text ELSE $1 END,
                          warm_worker = CASE WHEN $3 THEN $1 ELSE NULL END,
                          warm_runner_id = NULL, warm_extensions = 0,
                          warm_until = NULL, warm_expires_at = NULL, warm_granted = false,
                          lease_expires_at = now() + CASE WHEN execution_id IS NULL AND publication_id IS NULL THEN $2::double precision ELSE 30000 END * interval '1 millisecond',
                          started_at = COALESCE(started_at, now()), updated_at = now()
         FROM (
           -- NO KEY UPDATE, not UPDATE: a row being written that refers to the task
           -- (an event, a runner's record) holds a KEY SHARE lock on it, which
           -- FOR UPDATE would count as taken and skip. A runner started for that
           -- very task would then take another or find the queue empty and leave.
           SELECT id AS candidate, queued_at AS submitted FROM tasks
           WHERE status = 'queued' AND NOT cancel_requested AND ${limits ? CHAT_WORK : conversationLimit === undefined ? BOX : INFERENCE}
             AND (warm_until IS NULL OR warm_until <= now())
             ${
               limits
                 ? `AND (SELECT count(*) FROM tasks b WHERE b.status='running' AND ${CHAT_WORK})<$4
              AND (SELECT count(*) FROM tasks b WHERE b.requester_id=tasks.requester_id AND b.status='running' AND ${CHAT_WORK})<$5
              ${
                limits.commands === false
                  ? `AND (execution_id IS NULL OR EXISTS (SELECT 1 FROM conversation_executions c
                     WHERE c.id=tasks.execution_id AND c.checkpoint?'edit'))`
                  : ""
              }`
                 : ""
             }
           ORDER BY ${limits || conversationLimit !== undefined ? "queued_at" : "created_at"}, id
           FOR NO KEY UPDATE SKIP LOCKED
           LIMIT 1
         ) pending WHERE tasks.id = pending.candidate
         RETURNING tasks.*, greatest(0, extract(epoch from now()-pending.submitted)*1000)::float8 AS queue_ms`,
        [workerId, leaseMs, warm, ...(limits ? [limits.max, limits.perUser] : [])],
      );
      const task = rows[0];
      if (!task) return null;
      if (task.publication_id) {
        const publication = await this.publications(db, task).claim(
          workerId,
          task.locked_by.slice("conversation:box:".length),
        );
        return publication ? { ...mapTask(task), publication } : null;
      }
      if (task.execution_id) {
        const lease = task.locked_by.slice("conversation:box:".length);
        const result = await db.query<ExecutionRow>(
          "UPDATE conversation_executions SET phase='provisioning',claimed_at=now(),worker_id=$2,lease=$3 WHERE id=$1 AND phase='queued' RETURNING *",
          [task.execution_id, workerId, lease],
        );
        const row = result.rows[0]!;
        const repo = await this.executionRepo(db, row);
        if (!repo) {
          await this.closeExecution(db, row, failedExecution("access"));
          return null;
        }
        const { active } = await versions(db, task, row.turn);
        if (
          active?.id !== row.checkpoint.draftRevision ||
          active?.digest !== row.checkpoint.digest
        ) {
          await this.closeExecution(db, row, failedExecution("restore"));
          return null;
        }
        await this.insertEvent(db, task.id, "execution", {
          ...executionIdentity(row),
          phase: "provisioning",
          queueMs: Math.round(task.queue_ms),
        });
        repo.sandboxImage ??= (await this.getTla(repo.tlaId, db))?.settings.sandboxImage;
        return {
          ...mapTask(task),
          execution: {
            workspaceRoute: task.workspace_route,
            ...(task.environment && { environment: task.environment }),
            id: row.id,
            taskId: task.id,
            requesterId: row.requester_id,
            repo,
            lease,
            revision: row.revision,
            operation: row.operation,
            ...(row.checkpoint.baseline
              ? { baseline: true }
              : {
                  draft: active && { id: active.id, digest: active.digest, files: active.files },
                  digest: row.checkpoint.digest,
                  draftRevision: row.checkpoint.draftRevision,
                }),
            // A draft is saved against the branch head it was made on, as for an edit.
            ...(!row.checkpoint.baseline &&
              !row.checkpoint.edit &&
              !repo.readOnly &&
              row.checkpoint.headSha === row.revision.sha && { capture: true as const }),
            proposal: row.checkpoint.proposal,
            edit: row.checkpoint.edit,
            toolCallId: row.tool_call_id,
          },
        };
      }
      if (conversationLimit !== undefined) {
        const latest = await db.query<ExecutionRow>(
          "SELECT * FROM conversation_executions WHERE task_id=$1 AND turn=$2 ORDER BY created_at DESC LIMIT 1",
          [task.id, parseState(task.state).turn],
        );
        if (latest.rows[0])
          await this.insertEvent(db, task.id, "execution", {
            ...executionIdentity(latest.rows[0]),
            phase: "continuing",
          });
      }
      await this.insertEvent(db, task.id, "task.status", {
        status: "running",
        ...(conversationLimit !== undefined && {
          messageId: "answer-" + parseState(task.state).turn,
        }),
      });
      return {
        ...mapTask(task),
        ...(conversationLimit !== undefined && {
          queueMs: Math.round(task.queue_ms),
          privateReview: await reviewTurn(db, task),
          ...(task.analyst_session_id && { analystConnected: true }),
        }),
      };
    });
  }

  /** Serialize only slot allocation, never the external launch or a worker claim. */
  private async withRunnerSlot<T>(
    maxRunners: number,
    reserve: (db: Queryable) => Promise<T>,
  ): Promise<T | null> {
    return this.tx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(726241, hashtext(current_schema()))");
      const { rows } = await db.query<{ full: boolean }>(
        `SELECT count(*) >= $1 AS full FROM tasks
         WHERE ${SLOT_USED}`,
        [maxRunners],
      );
      return rows[0]!.full ? null : reserve(db);
    });
  }

  async grantWarmTask(taskId: string, maxRunners = Number.MAX_SAFE_INTEGER): Promise<boolean> {
    return !!(await this.withRunnerSlot(maxRunners, async (db) => {
      const result = await db.query(
        `UPDATE tasks SET warm_granted = true
         WHERE id = $1 AND ${BOX} AND status = 'queued' AND NOT cancel_requested
           AND warm_until > now() AND NOT warm_granted`,
        [taskId],
      );
      return result.rowCount === 1;
    }));
  }

  async extendWorkspace(taskId: string, expiresAt: string): Promise<Task> {
    // Compare and advance in one write. Multiple tabs cannot spend two minutes
    // on the same deadline or revive an expired or evicted workspace.
    const { rows } = await this.pool.query<TaskRow>(
      `UPDATE tasks SET warm_expires_at = warm_expires_at + interval '1 minute',
         warm_extensions = warm_extensions + 1,
         warm_until = greatest(warm_until, now() + interval '2 seconds')
       WHERE id = $1 AND status IN ('completed','failed','cancelled','awaiting_input')
         AND warm_until > now() AND warm_expires_at = $2::timestamptz
         AND warm_expires_at > now() AND warm_expires_at <= now() + interval '20 seconds'
         AND warm_extensions < 3 AND NOT warm_granted
       RETURNING *`,
      [taskId, expiresAt],
    );
    if (!rows[0]) throw new StoreError("conflict", "This workspace cannot be extended.");
    return mapTask(rows[0]);
  }

  async releaseWorkspace(taskId: string, expiresAt: string): Promise<Task> {
    const { rows } = await this.pool.query<TaskRow>(
      `UPDATE tasks SET warm_until = NULL, warm_expires_at = NULL
       WHERE id = $1 AND status IN ('completed','failed','cancelled','awaiting_input')
         AND warm_until > now() AND warm_expires_at = $2::timestamptz
         AND warm_expires_at > now() AND NOT warm_granted
       RETURNING *`,
      [taskId, expiresAt],
    );
    if (!rows[0]) throw new StoreError("conflict", "This workspace is no longer idle.");
    return mapTask(rows[0]);
  }

  async trimWarmRunners(maxWarm: number, maxRunners: number): Promise<void> {
    // Recount here: a fast runner may have finished since the dispatch snapshot.
    // Granted follow-ups and cold launches take priority over idle workspaces.
    await this.pool.query(
      `UPDATE tasks SET warm_until = NULL, warm_expires_at = NULL, warm_granted = false
       WHERE (warm_until <= now() AND warm_expires_at IS NOT NULL)
          OR (id IN (
         SELECT id FROM tasks WHERE warm_until > now() AND NOT warm_granted
         ORDER BY (status = 'queued') DESC, updated_at DESC, id
         OFFSET (SELECT greatest(0, least($1::int, $2::int - count(*))) FROM tasks
           WHERE ${BOX} AND (status = 'running' OR (status = 'queued' AND
             (warm_granted OR warm_until IS NULL OR warm_until <= now()))))
       ) AND warm_until > now() AND NOT warm_granted)`,
      [maxWarm, maxRunners],
    );
  }

  async pollWarmTask(
    taskId: string,
    workerId: string,
    leaseMs: number,
    remainingMs: number,
    workspaceReady = false,
    runnerId = workerId,
  ): Promise<"idle" | "claimed" | "gone"> {
    return this.tx(async (db) => {
      const { rows } = await db.query<{ status: string; warm_granted: boolean }>(
        `SELECT status, warm_granted FROM tasks WHERE id = $1 AND ${BOX} AND warm_worker = $2
         AND warm_until > now() FOR NO KEY UPDATE`,
        [taskId, workerId],
      );
      const row = rows[0];
      if (!row) return "gone";
      if (remainingMs <= 0) {
        await db.query(
          "UPDATE tasks SET warm_until = NULL, warm_expires_at = NULL, warm_granted = false WHERE id = $1",
          [taskId],
        );
        if (row.status === "queued") await this.notifyQueued(db);
        return "gone";
      }
      if (row.status !== "queued" || !row.warm_granted) {
        await db.query(
          `UPDATE tasks SET warm_until = least(now() + interval '10 seconds',
             coalesce(warm_expires_at, now() + $2::double precision * interval '1 millisecond')),
             warm_runner_id = $4,
             warm_expires_at = CASE WHEN $3 THEN coalesce(warm_expires_at,
               date_trunc('milliseconds', now() + $2::double precision * interval '1 millisecond')) END
           WHERE id = $1 AND (warm_until < now() + interval '5 seconds'
             OR (warm_expires_at IS NULL AND ($3 OR $2 < 5000)))`,
          [taskId, remainingMs, workspaceReady, runnerId],
        );
        return "idle";
      }
      await db.query(
        `UPDATE tasks SET status = 'running', locked_by = $2, updated_at = now(),
           warm_until = NULL, warm_expires_at = NULL, warm_granted = false,
           warm_extensions = 0, warm_runner_id = NULL,
           lease_expires_at = now() + $3::double precision * interval '1 millisecond'
         WHERE id = $1`,
        [taskId, workerId, leaseMs],
      );
      await this.insertEvent(db, taskId, "task.status", { status: "running" });
      return "claimed";
    });
  }

  async heartbeat(taskId: string, workerId: string, leaseMs: number): Promise<Heartbeat> {
    const { rows } = await this.pool.query<{ cancel_requested: boolean }>(
      `UPDATE tasks SET lease_expires_at = now() + $3::double precision * interval '1 millisecond'
       WHERE id = $1 AND locked_by = $2 AND status = 'running' AND (${BOX} OR (${MANAGED} AND lease_expires_at > now()))
       RETURNING cancel_requested`,
      [taskId, workerId, leaseMs],
    );
    if (rows[0]) return { owned: true, cancelRequested: rows[0].cancel_requested };
    const task = await this.getTask(taskId);
    return { owned: false, cancelRequested: task?.cancelRequested ?? false };
  }

  async waitForCancel(taskId: string, workerId: string, signal: AbortSignal): Promise<boolean> {
    // Listen before reading, including on an HTTP runner reconnect. A notification
    // alone could belong to an earlier turn or another schema in this database.
    let wake!: () => void;
    const notice = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const unsubscribe = await this.listener.subscribe("af_cancel", (id) => {
      if (id === taskId) wake();
    });
    signal.addEventListener("abort", wake);
    try {
      const requested = async () => {
        const { rows } = await this.pool.query<{ cancel_requested: boolean }>(
          `SELECT cancel_requested FROM tasks
           WHERE id = $1 AND (${BOX} OR ${MANAGED}) AND locked_by = $2 AND status = 'running' AND lease_expires_at > now()`,
          [taskId, workerId],
        );
        if (!rows[0]) throw new StoreError("conflict", "This runner no longer holds the task.");
        return rows[0].cancel_requested;
      };
      if (signal.aborted) return false;
      if (await requested()) return true;
      await notice;
      return !signal.aborted && (await requested());
    } finally {
      signal.removeEventListener("abort", wake);
      unsubscribe();
    }
  }

  async holdsLease(taskId: string, workerId: string, includeWarm = false): Promise<boolean> {
    // Labels come from outside the database; anything that is not a task id holds nothing.
    if (!UUID.test(taskId)) return false;
    const { rows } = await this.pool.query(
      `SELECT 1 FROM tasks
       WHERE id = $1 AND (${BOX} OR ${MANAGED}) AND ((locked_by = $2 AND status = 'running' AND lease_expires_at > now())
         OR ($3 AND warm_worker = $2 AND warm_until > now())
       OR (lease_expires_at>now() AND publication_id IN (SELECT id FROM private_publications WHERE worker_id=$2))
       OR (lease_expires_at>now() AND execution_id IN (SELECT id FROM conversation_executions WHERE worker_id=$2)))`,
      [taskId, workerId, includeWarm],
    );
    return rows.length > 0;
  }

  async releaseTask(taskId: string, workerId: string): Promise<void> {
    await this.pool.query(
      `UPDATE tasks SET locked_by = NULL, lease_expires_at = NULL
       WHERE id = $1 AND locked_by = $2`,
      [taskId, workerId],
    );
  }

  async queueSnapshot(limit: number): Promise<QueueSnapshot> {
    // One statement, so one snapshot: read apart, a claim landing in between would
    // be in neither the queue nor the count, and the dispatcher would start a runner too many.
    const { rows } = await this.pool.query<{
      running: string;
      id: string | null;
      queued_at: Date | null;
      pending: boolean | null;
      retry: boolean;
      warm: boolean | null;
      warm_granted: boolean;
    }>(
      `SELECT r.running, q.id, q.queued_at, q.warm, q.warm_granted, q.pending, q.retry
       FROM (SELECT count(*) AS running FROM tasks WHERE status = 'running' AND ${BOX}) r
       LEFT JOIN LATERAL (
         SELECT id, queued_at, created_at, warm_granted, warm_until > now() AS warm,
           dispatch_until > now() AS pending, dispatch_id IS NOT NULL AND dispatch_until <= now() AS retry
         FROM tasks
         WHERE status = 'queued' AND NOT cancel_requested AND ${BOX}
         ORDER BY queued_at, id LIMIT $1
       ) q ON true
       ORDER BY q.queued_at, q.id`,
      [limit],
    );
    return {
      queued: rows.flatMap((row) =>
        row.id && row.queued_at
          ? [
              {
                id: row.id,
                queuedAt: row.queued_at,
                ...(row.pending && { pending: true }),
                ...(row.retry && { retry: true }),
                ...(row.warm && { warm: true, granted: row.warm_granted }),
              },
            ]
          : [],
      ),
      running: Number(rows[0]?.running ?? 0),
    };
  }

  async recoverConversations(maxAttempts: number): Promise<number> {
    return this.tx(async (db) => {
      const { rows } = await db.query<TaskRow>(
        // A running task with no lease at all has no worker either: treat it the same.
        `SELECT * FROM tasks
         WHERE (status = 'running' AND (${SERVICE} AND ${MANAGED}) AND (lease_expires_at IS NULL OR lease_expires_at < now()))
         OR (${MANAGED} AND (execution_id IS NOT NULL OR publication_id IS NOT NULL) AND status='queued' AND queued_at < now()-interval '30 minutes')
         ORDER BY created_at FOR UPDATE SKIP LOCKED`,
      );
      let requeued = false;
      for (const task of rows) {
        const attempts = task.attempts + 1;
        if (task.publication_id) {
          await this.publications(db, task).interrupted();
        } else if (task.cancel_requested) {
          await this.cancelTask(db, task.id, "cancelled after the worker lost its lease");
        } else if (task.execution_id) {
          const execution = (
            await db.query<ExecutionRow>("SELECT * FROM conversation_executions WHERE id=$1", [
              task.execution_id,
            ])
          ).rows[0]!;
          await this.closeExecution(
            db,
            execution,
            failedExecution(
              execution.phase === "running"
                ? "uncertain"
                : execution.phase === "queued"
                  ? "expired"
                  : "infrastructure",
            ),
          );
        } else if (attempts > maxAttempts) {
          const error = `Worker lease expired ${attempts} times (max ${maxAttempts}); giving up`;
          await db.query(
            `UPDATE tasks SET status = 'failed', error = $2, attempts = $3, finished_at = now(),
                              state=CASE WHEN ${SERVICE} THEN jsonb_set(coalesce(state,'{}'::jsonb) - 'attachment' - 'approvedPlanId' - 'publicationRevision' - 'reviewFix','{lastMessageSeq}',
                               to_jsonb(coalesce((SELECT max(seq) FROM task_events WHERE task_id=$1 AND type='user.message'),0))) ELSE state END,
                              updated_at = now(), locked_by = NULL, lease_expires_at = NULL
             WHERE id = $1`,
            [task.id, error, attempts],
          );
          await this.keepUnfinished(db, task, "The service stopped several times while working.");
          await this.interruptedDraft(db, task);
          await this.insertEvent(db, task.id, "task.failed", { error });
          await this.leaveReport(db, task, "failed", error);
        } else {
          await db.query(
            `UPDATE tasks SET status = 'queued', attempts = $2, updated_at = now(),
                              locked_by = NULL, lease_expires_at = NULL
             WHERE id = $1`,
            [task.id, attempts],
          );
          await this.insertEvent(db, task.id, "task.log", {
            message: `Worker lease expired; requeued (attempt ${attempts} of ${maxAttempts})`,
          });
          requeued = true;
        }
      }
      if (requeued) await this.notifyQueued(db);
      return rows.length;
    });
  }

  // ---- Notifications ------------------------------------------------------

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

  // ---- DirectoryStore -----------------------------------------------------

  async listCatalogForUser(userId: string): Promise<CatalogTla[]> {
    const { rows } = await this.pool.query<TlaRow>(
      `SELECT t.* FROM tlas t WHERE t.active AND ${USER_MAY_USE_TLA}
       ORDER BY (t.owner_user_id IS NOT NULL), t.key`,
      [userId],
    );
    const repos = await this.listReposForUser(userId);
    return rows.map((row) => ({
      ...mapTla(row),
      repos: repos.filter((repo) => repo.tlaId === row.id),
    }));
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      "SELECT * FROM users WHERE lower(email) = lower($1)",
      [email],
    );
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async upsertUser(input: {
    email: string;
    displayName: string;
    isAdmin: boolean;
    scmLogins: Record<string, string>;
  }): Promise<User> {
    const { rows } = await this.pool.query<UserRow>(
      `INSERT INTO users (email, display_name, is_admin, scm_logins) VALUES ($1, $2, $3, $4)
       ON CONFLICT (lower(email)) DO UPDATE
         SET display_name = EXCLUDED.display_name, is_admin = EXCLUDED.is_admin,
             scm_logins = EXCLUDED.scm_logins
       RETURNING *`,
      [input.email, input.displayName, input.isAdmin, JSON.stringify(input.scmLogins)],
    );
    return mapUser(rows[0]!);
  }

  async createApiToken(
    input: Parameters<DirectoryStore["createApiToken"]>[0],
  ): Promise<{ id: string }> {
    const { userId, name, tokenHash, gitlabSession } = input;
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO api_tokens (user_id, name, token_hash, gitlab_session)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, name, tokenHash, gitlabSession ?? false],
    );
    return { id: rows[0]!.id };
  }

  async connectAnalyst(
    userId: string,
    tokenHash: string,
    analyst: { sealed: string; expiresAt: Date },
  ): Promise<boolean> {
    // Clear expired ciphertext after a successful connection. Skip other
    // logins being renewed or used concurrently instead of blocking them.
    const result = await this.pool.query(
      `WITH connected AS (
         UPDATE api_tokens SET analyst_grant=$3, analyst_expires_at=$4
         WHERE user_id=$1 AND token_hash=$2 AND gitlab_session AND revoked_at IS NULL
           AND mcp_expires_at IS NULL AND $4::timestamptz > now()
         RETURNING id
       ), expired AS (
         UPDATE api_tokens SET analyst_grant=NULL, analyst_expires_at=NULL WHERE id IN (
           SELECT id FROM api_tokens
           WHERE analyst_expires_at <= now() AND id <> (SELECT id FROM connected)
           ORDER BY analyst_expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
         )
       )
       SELECT id FROM connected`,
      [userId, tokenHash, analyst.sealed, analyst.expiresAt],
    );
    return result.rowCount === 1;
  }

  async createMcpToken(userId: string, name: string, tokenHash: string): Promise<McpToken> {
    const { rows } = await this.pool.query<McpToken>(
      `INSERT INTO api_tokens (user_id, name, token_hash, mcp_expires_at)
       VALUES ($1, $2, $3, now() + interval '30 days') RETURNING ${MCP_TOKEN_FIELDS}`,
      [userId, name, tokenHash],
    );
    return rows[0]!;
  }

  async listMcpTokens(userId: string): Promise<McpToken[]> {
    const { rows } = await this.pool.query<McpToken>(
      `SELECT ${MCP_TOKEN_FIELDS} FROM api_tokens
       WHERE user_id=$1 AND mcp_expires_at > now() AND revoked_at IS NULL ORDER BY created_at DESC`,
      [userId],
    );
    return rows;
  }

  async revokeMcpToken(userId: string, id: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE api_tokens SET revoked_at=now()
       WHERE user_id=$1 AND id=$2 AND mcp_expires_at IS NOT NULL AND revoked_at IS NULL`,
      [userId, id],
    );
    return result.rowCount === 1;
  }

  async findUserByTokenHash(
    tokenHash: string,
    mcpOnly = false,
  ): Promise<(User & { gitlabSession?: true; analystSessionId?: string }) | null> {
    const { rows } = await this.pool.query<
      UserRow & { gitlab_session: boolean; analyst_session_id: string | null }
    >(
      `WITH t AS (
         UPDATE api_tokens SET last_used_at = now()
         WHERE token_hash = $1 AND revoked_at IS NULL
           AND (CASE WHEN $2 THEN mcp_expires_at > now() ELSE mcp_expires_at IS NULL END)
         RETURNING user_id, gitlab_session, CASE WHEN analyst_expires_at > now() THEN id END AS analyst_session_id
       )
       SELECT u.*, t.gitlab_session, t.analyst_session_id FROM users u JOIN t ON t.user_id = u.id`,
      [tokenHash, mcpOnly],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      ...mapUser(row),
      ...(row.gitlab_session && { gitlabSession: true }),
      ...(row.analyst_session_id && { analystSessionId: row.analyst_session_id }),
    };
  }

  async analystGrant(taskId: string, requesterId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ analyst_grant: string }>(
      `SELECT a.analyst_grant FROM tasks t
       JOIN api_tokens a ON a.id=t.analyst_session_id AND a.user_id=t.requester_id
       WHERE t.id=$1 AND t.requester_id=$2 AND t.options->>'workflow'='conversation'
         AND a.gitlab_session AND a.revoked_at IS NULL AND a.mcp_expires_at IS NULL AND a.analyst_expires_at > now()`,
      [taskId, requesterId],
    );
    return rows[0]?.analyst_grant ?? null;
  }

  async revokeApiTokens(userId: string): Promise<number> {
    const result = await this.pool.query(
      "UPDATE api_tokens SET revoked_at=now(), analyst_grant=NULL, analyst_expires_at=NULL WHERE user_id=$1 AND revoked_at IS NULL",
      [userId],
    );
    return result.rowCount ?? 0;
  }

  async revokeApiToken(tokenHash: string): Promise<boolean> {
    const result = await this.pool.query(
      "UPDATE api_tokens SET revoked_at=now(), analyst_grant=NULL, analyst_expires_at=NULL WHERE token_hash=$1 AND revoked_at IS NULL",
      [tokenHash],
    );
    return (result.rowCount ?? 0) > 0;
  }

  // ---- AccountStore -------------------------------------------------------

  async findScmAccount(provider: string, subject: string): Promise<ScmAccount | null> {
    const { rows } = await this.pool.query<ScmAccountRow>(
      "SELECT * FROM scm_accounts WHERE provider = $1 AND subject = $2",
      [provider, subject],
    );
    return rows[0] ? mapScmAccount(rows[0]) : null;
  }

  async getScmAccountForUser(userId: string, provider: string): Promise<ScmAccount | null> {
    const { rows } = await this.pool.query<ScmAccountRow>(
      "SELECT * FROM scm_accounts WHERE user_id = $1 AND provider = $2",
      [userId, provider],
    );
    return rows[0] ? mapScmAccount(rows[0]) : null;
  }

  async saveScmAccount(input: {
    userId: string;
    provider: string;
    subject: string;
    login: string;
    credentials: string | null;
  }): Promise<ScmAccount> {
    const { rows } = await this.pool.query<ScmAccountRow>(
      `INSERT INTO scm_accounts (provider, subject, user_id, login, credentials)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, subject) DO UPDATE
         SET login = EXCLUDED.login, credentials = EXCLUDED.credentials, updated_at = now()
       RETURNING *`,
      [input.provider, input.subject, input.userId, input.login, input.credentials],
    );
    return mapScmAccount(rows[0]!);
  }

  async findUserByScmLogin(provider: string, login: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      "SELECT * FROM users WHERE lower(scm_logins->>$1) = lower($2) ORDER BY created_at LIMIT 1",
      [provider, login],
    );
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async syncWorkspace(input: Parameters<AccountStore["syncWorkspace"]>[0]): Promise<void> {
    await this.tx(async (db) => {
      // Serialize the first claim of a shared workspace key across callers.
      await db.query(
        "SELECT pg_advisory_xact_lock(7214, hashtext($1)) WHERE NOT EXISTS (SELECT 1 FROM tlas WHERE key = $1)",
        [input.key],
      );
      // Keys are unique across TLAs. A login someone else held before a rename can
      // still be taken here; the user id keeps this one distinct.
      const taken = await db.query(
        "SELECT 1 FROM tlas WHERE key = $1 AND owner_user_id IS DISTINCT FROM $2",
        [input.key, input.userId],
      );
      const key = taken.rows.length > 0 ? `${input.key}-${input.userId.slice(0, 8)}` : input.key;
      const settings = JSON.stringify({ scmProvider: input.provider, submission: "members" });
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO tlas (key, name, description, settings, active, owner_user_id)
         VALUES ($1, $2, 'Repositories you connected', $3, true, $4)
         ON CONFLICT (owner_user_id, (settings->>'scmProvider')) WHERE owner_user_id IS NOT NULL DO UPDATE
           SET key = EXCLUDED.key, name = EXCLUDED.name, settings = EXCLUDED.settings,
               active = true
         RETURNING id`,
        [key, input.name, settings, input.userId],
      );
      const tlaId = rows[0]!.id;
      let repos = input.repos;
      if (typeof repos === "function") {
        const current = await db.query<WorkspaceRepo>(
          `SELECT name, slug, description, read_only AS "readOnly", COALESCE(default_branch, '') AS "defaultBranch"
           FROM repos WHERE tla_id = $1 AND active ORDER BY lower(name)`,
          [tlaId],
        );
        repos = repos(current.rows);
      }
      // A short name can move to a different project, even after a disconnect.
      // Free those names first. Never repurpose a repo ID held by an earlier task.
      await db.query(
        `UPDATE repos r SET name = r.slug
         FROM unnest($2::text[], $3::text[]) AS target(name, slug)
         WHERE r.tla_id = $1 AND lower(r.name) = lower(target.name)
           AND lower(r.slug) <> lower(target.slug)`,
        [tlaId, repos.map((r) => r.name), repos.map((r) => r.slug)],
      );
      for (const repo of repos) {
        // A repo is recognised by its slug, so a rename of its short name (a clash
        // that came or went) updates the row instead of adding a second one.
        const updated = await db.query(
          `UPDATE repos SET name = $3, description = $4, default_branch = $5,
                            scm_provider = $6, active = true, read_only = COALESCE($7, read_only)
           WHERE tla_id = $1 AND lower(slug) = lower($2)`,
          [
            tlaId,
            repo.slug,
            repo.name,
            repo.description,
            repo.defaultBranch,
            input.provider,
            repo.readOnly ?? null,
          ],
        );
        if ((updated.rowCount ?? 0) > 0) continue;
        await db.query(
          `INSERT INTO repos (tla_id, name, slug, scm_provider, description, default_branch, read_only)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            tlaId,
            repo.name,
            repo.slug,
            input.provider,
            repo.description,
            repo.defaultBranch,
            repo.readOnly ?? false,
          ],
        );
      }
      if (!input.append)
        await db.query(
          `UPDATE repos SET active = false
         WHERE tla_id = $1 AND active AND lower(slug) <> ALL($2::text[])`,
          [tlaId, repos.map((repo) => repo.slug.toLowerCase())],
        );
      await db.query(
        "UPDATE scm_accounts SET repos_synced_at = now() WHERE user_id = $1 AND provider = $2",
        [input.userId, input.provider],
      );
    });
  }

  async countWorkspaceRepos(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      `SELECT count(*) FROM repos r JOIN tlas t ON t.id = r.tla_id
       WHERE t.owner_user_id = $1 AND t.active AND r.active`,
      [userId],
    );
    return Number(rows[0]!.count);
  }

  async countActiveTasks(
    userId: string,
    db: Queryable = this.pool,
    conversation = false,
  ): Promise<number> {
    const { rows } = await db.query<{ count: string }>(
      `SELECT count(*) FROM tasks WHERE requester_id = $1 AND parent_task_id IS NULL
         AND ${ACTIVE_TASK} AND ${conversation ? INFERENCE : BOX}`,
      [userId],
    );
    return Number(rows[0]!.count);
  }

  // ---- RunnerRegistry -----------------------------------------------------

  async runnerStarted(id: string, taskId: string): Promise<void> {
    // The runner may have reported before its start was written down.
    await this.pool.query(
      `INSERT INTO runners (id, task_id) VALUES ($1, $2)
       ON CONFLICT (id) DO UPDATE SET task_id = COALESCE(runners.task_id, EXCLUDED.task_id)`,
      [id, taskId],
    );
    // Runners are kept for good; their reports, one each 5 s, are the bulk and go after 30 days.
    await this.pool.query("DELETE FROM runner_samples WHERE at < now() - interval '30 days'");
  }

  async getRunner(id: string): Promise<RunnerRecord | null> {
    const { rows } = await this.pool.query<RunnerRow>("SELECT * FROM runners WHERE id = $1", [id]);
    return rows[0] ? mapRunner(rows[0]) : null;
  }

  async runnerSamples(id: string): Promise<RunnerSample[]> {
    const { rows } = await this.pool.query<{
      at: Date;
      task_id: string | null;
      cpu_percent: number | null;
      mem_used_mb: number | null;
    }>(
      `SELECT at, task_id, cpu_percent, mem_used_mb FROM runner_samples
       WHERE runner_id = $1 ORDER BY at`,
      [id],
    );
    return rows.map((row) => ({
      at: row.at,
      taskId: row.task_id,
      cpuPercent: row.cpu_percent,
      memUsedMb: row.mem_used_mb,
    }));
  }

  async listRunners(): Promise<RunnerRecord[]> {
    const { rows } = await this.pool.query<RunnerRow>(
      `(SELECT * FROM runners WHERE ended_at IS NULL AND started_at > now() - interval '1 day'
        ORDER BY started_at DESC LIMIT 100)
       UNION ALL
       (SELECT * FROM runners WHERE ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 20)
       ORDER BY started_at DESC`,
    );
    return rows.map(mapRunner);
  }

  async runnerHistory({ limit, after }: RunnerHistoryPage): Promise<RunnerRecord[]> {
    // By the millisecond, as the API hands start times out: a cursor made from one finds
    // its own place again, so no runner is skipped or listed twice.
    const { rows } = await this.pool.query<RunnerRow>(
      `SELECT * FROM runners
       WHERE $1::timestamptz IS NULL OR (date_trunc('milliseconds', started_at), id) < ($1, $2)
       ORDER BY date_trunc('milliseconds', started_at) DESC, id DESC
       LIMIT $3`,
      [after?.startedAt ?? null, after?.id ?? "", limit],
    );
    return rows.map(mapRunner);
  }

  async runnersForTask(taskId: string): Promise<RunnerRecord[]> {
    const { rows } = await this.pool.query<RunnerRow>(
      `SELECT * FROM runners
       WHERE task_id = $1 OR id IN (SELECT runner_id FROM runner_samples WHERE task_id = $1)
       ORDER BY started_at DESC
       LIMIT 100`,
      [taskId],
    );
    return rows.map(mapRunner);
  }

  async stepsBetween(
    taskIds: readonly string[],
    from: Date,
    to: Date | null,
  ): Promise<StepStart[]> {
    if (taskIds.length === 0) return [];
    const { rows } = await this.pool.query<{ task_id: string; step: string; created_at: Date }>(
      `SELECT task_id, CASE WHEN type = 'step.started' THEN payload->>'step' ELSE 'idle' END AS step,
              created_at FROM task_events
       WHERE task_id = ANY($1::uuid[])
         AND ((type = 'step.started' AND payload->>'step' IS NOT NULL)
              OR type IN ('task.completed','task.failed','task.cancelled','input.requested'))
         AND created_at >= $2 AND ($3::timestamptz IS NULL OR created_at <= $3)
       ORDER BY created_at, seq`,
      [taskIds, from, to],
    );
    return rows.map((row) => ({ taskId: row.task_id, step: row.step, at: row.created_at }));
  }

  async currentWork(taskId: string): Promise<{ step: string | null; tool: string | null }> {
    const { rows } = await this.pool.query<EventRow>(
      `SELECT DISTINCT ON (type) * FROM task_events
       WHERE task_id = $1 AND type IN ('step.started', 'agent.tool')
         AND payload->>'phase' IS DISTINCT FROM 'finished'
       ORDER BY type, seq DESC`,
      [taskId],
    );
    const events = rows.map(mapEvent);
    const step = events.find((event) => event.type === "step.started");
    const tool = events.find((event) => event.type === "agent.tool");
    const { step: name } = step?.payload ?? {};
    const { tool: called, summary } = tool?.payload ?? {};
    // A tool from before the step began says nothing about now.
    const current = tool && tool.seq > (step?.seq ?? 0) && typeof called === "string";
    return {
      step: typeof name === "string" ? name : null,
      tool: current
        ? `${called} ${typeof summary === "string" ? summary : ""}`
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 200)
        : null,
    };
  }
}

interface RunnerRow {
  id: string;
  task_id: string | null;
  started_at: Date;
  seen_at: Date | null;
  ended_at: Date | null;
  cpus: number | null;
  cpu_percent: number | null;
  mem_used_mb: number | null;
  mem_limit_mb: number | null;
  mem_peak_mb: number | null;
  cpu_peak_percent: number | null;
}

function mapRunner(row: RunnerRow): RunnerRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    startedAt: row.started_at,
    seenAt: row.seen_at,
    endedAt: row.ended_at,
    cpus: row.cpus,
    cpuPercent: row.cpu_percent,
    memUsedMb: row.mem_used_mb,
    memLimitMb: row.mem_limit_mb,
    memPeakMb: row.mem_peak_mb,
    cpuPeakPercent: row.cpu_peak_percent,
  };
}

interface ScmAccountRow {
  provider: string;
  subject: string;
  user_id: string;
  login: string;
  credentials: string | null;
  repos_synced_at: Date | null;
}

function mapScmAccount(row: ScmAccountRow): ScmAccount {
  return {
    userId: row.user_id,
    provider: row.provider,
    subject: row.subject,
    login: row.login,
    credentials: row.credentials,
    reposSyncedAt: row.repos_synced_at,
  };
}
