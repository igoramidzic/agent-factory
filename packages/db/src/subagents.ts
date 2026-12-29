import type pg from "pg";
import {
  type Effort,
  initialState,
  MAIN_AGENT,
  parseState,
  type PipelineState,
  type SentMessage,
  sentRecord,
  StoreError,
  subagentLimits,
  type Task,
} from "@af/core";
import { type Db, pgCode, transaction } from "./db";
import { inherit } from "./drafts";
import { insertEvent, notifyQueued } from "./events";
import { followUp, requeue, startsTurn } from "./messages";
import { type AgentReport, mapTask, type TaskRow, toJson } from "./rows";
import { isTerminal, unlocked, working } from "./tasks";

// Sub-agents: chats that another chat started, and the messages between them.

/** The sub-agents a chat started, oldest first, archived ones included. */
export async function listAgents(db: Db, parentId: string): Promise<Task[]> {
  const { rows } = await db.query<TaskRow>(
    "SELECT * FROM tasks WHERE parent_task_id=$1 ORDER BY agent_ordinal, created_at",
    [parentId],
  );
  return rows.map(mapTask);
}

/**
 * The requester's own latest words in a chat: what a turn started only by other agents
 * answers to. Null on a sub-agent the requester never wrote to.
 */
export async function lastRequesterMessage(db: Db, taskId: string): Promise<string | null> {
  const { rows } = await db.query<{ text: string | null }>(
    `SELECT payload->>'text' AS text FROM task_events
     WHERE task_id=$1 AND type='user.message' AND NOT payload ? 'from'
     ORDER BY seq DESC LIMIT 1`,
    [taskId],
  );
  if (rows[0]) return rows[0].text ?? "";
  const opening = await db.query<{ prompt: string }>(
    "SELECT prompt FROM tasks WHERE id=$1 AND parent_task_id IS NULL",
    [taskId],
  );
  return opening.rows[0]?.prompt ?? null;
}

/**
 * What the requester typed since the chat was last published or stopped, oldest first, up to
 * the message the running turn has read. Other agents' messages are never part of it. `except`:
 * what this turn pushed to other repositories does not count, since one message can ask for all.
 */
export async function standingMessages(
  db: Db,
  taskId: string,
  through: number,
  except?: { turn: number; repository: string },
): Promise<string[]> {
  const { rows } = await db.query<{ text: string }>(
    `WITH since AS (
       SELECT coalesce(max(seq),0) AS seq FROM task_events
       WHERE task_id=$1 AND type IN ('publication','task.cancelled')
         AND NOT (type='publication' AND $3::text IS NOT NULL AND payload->>'answer'=$3
           AND NOT EXISTS (SELECT 1 FROM private_publications p WHERE p.task_id=$1
             AND p.id::text=payload->>'id' AND p.policy#>>'{repo,id}'=$4))
     )
     SELECT text FROM (
       SELECT 0 AS seq, t.prompt AS text FROM tasks t, since
       WHERE t.id=$1 AND t.parent_task_id IS NULL AND since.seq=0
       UNION ALL
       SELECT e.seq, e.payload->>'text' FROM task_events e, since
       WHERE e.task_id=$1 AND e.type='user.message' AND NOT e.payload ? 'from'
         AND e.seq>since.seq AND e.seq<=$2
     ) said WHERE text<>'' ORDER BY seq`,
    [taskId, through, except ? "answer-" + except.turn : null, except?.repository ?? null],
  );
  return rows.map((row) => row.text);
}

/**
 * What a chat's agent sent other agents, oldest first: a sub-agent's messages to its
 * parent, or a parent's briefs and messages to its sub-agents. Read from where they
 * arrived, so a turn that failed or was stopped after sending one still counts.
 */
export async function sentMessages(db: Db, taskId: string): Promise<SentMessage[]> {
  const { rows } = await db.query<SentMessage>(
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
export async function spawnAgent(
  pool: pg.Pool,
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
  | { refused: "lease" }
  | { refused: "nested" | "active" | "total" }
> {
  try {
    return await transaction(pool, async (db) => {
      const parent = await working(db, parentId, workerId);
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
           project_id, environment, parent_task_id, agent_name, agent_ordinal)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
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
          parentId,
          input.name,
          Math.max(-1, ...siblings.map((row) => row.agent_ordinal ?? 0)) + 1,
        ],
      );
      const agent = created.rows[0]!;
      await inherit(db, parent, agent);
      await insertEvent(db, agent.id, "task.created", {
        title: input.name,
        intent: input.intent,
        from: { kind: "parent", taskId: parentId },
      });
      await notifyQueued(db);
      return { agent: mapTask(agent) };
    });
  } catch (error) {
    // Names are compared by the database too, which may fold a letter this process did not.
    if (pgCode(error) !== "23505") throw error;
    const existing = (await listAgents(pool, parentId)).find(
      (agent) => agent.agent?.name.toLowerCase() === input.name.toLowerCase(),
    );
    return existing ? { refused: "exists", existing } : { refused: "total" };
  }
}

/**
 * A message from a chat's agent to one of its sub-agents. A working sub-agent reads it
 * at its next step. An idle one starts a turn with the permissions it was started with.
 */
export async function messageAgent(
  pool: pg.Pool,
  parentId: string,
  workerId: string,
  name: string,
  text: string,
): Promise<
  | { agent: Task; started: boolean }
  | { refused: "lease" }
  | { refused: "unknown" | "stopping" | "closed" | "publishing" }
> {
  return transaction(pool, async (db) => {
    // Parent first, then the sub-agent: the order every path that holds both uses.
    const parent = await working(db, parentId, workerId);
    if (!parent) return { refused: "lease" as const };
    const { rows } = await db.query<TaskRow>(
      "SELECT * FROM tasks WHERE parent_task_id=$1 AND lower(agent_name)=lower($2) FOR UPDATE",
      [parentId, name],
    );
    const agent = rows[0];
    if (!agent) return { refused: "unknown" as const };
    if (agent.archived_at) return { refused: "closed" as const };
    if (agent.cancel_requested) return { refused: "stopping" as const };
    const from = { kind: "parent", taskId: parentId };
    if (agent.status === "queued" || agent.status === "running") {
      await insertEvent(db, agent.id, "user.message", { text, steer: true, from });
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
    state.publicationRevision = undefined;
    state.createRequest = undefined;
    state.attachment = undefined;
    delete state.reviewFix;
    await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [agent.id, toJson(state)]);
    return {
      agent: await followUp(db, agent.id, text, undefined, { from }),
      started: true,
    };
  });
}

/**
 * A message from a sub-agent's running turn to the chat that started it: a question, or
 * something it only passes on. Either starts a resting parent. False: that chat is gone, or
 * the turn no longer owns the sub-agent. The sub-agent's row is read without a lock, since a
 * parent's lock always comes first.
 */
export async function messageParent(
  pool: pg.Pool,
  agentId: string,
  workerId: string,
  text: string,
  question: boolean,
): Promise<boolean> {
  const owned = await pool.query<TaskRow>(
    `SELECT * FROM tasks
     WHERE id=$1 AND status='running' AND locked_by=$2
       AND lease_expires_at > clock_timestamp() AND NOT cancel_requested`,
    [agentId, workerId],
  );
  const agent = owned.rows[0] && mapTask(owned.rows[0]).agent;
  if (!agent) return false;
  return transaction(pool, async (db) => {
    const { rows } = await db.query<TaskRow>("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [
      agent.parentId,
    ]);
    const parent = rows[0];
    if (!parent) return false;
    await insertEvent(db, parent.id, "user.message", {
      text,
      from: { kind: "agent", taskId: agentId, name: agent.name, ordinal: agent.ordinal },
      ...(!question && { note: true }),
    });
    await wakeForAgents(db, parent);
    return true;
  });
}

/**
 * A sub-agent's turn ended. Leave what the parent should hear on the sub-agent's own
 * row, in the transaction that ends the turn. The parent's row is not touched here:
 * deliverAgentReports hands it over, locking the parent first.
 */
export async function leaveReport(
  db: Db,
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
  await notifyQueued(db);
}

/**
 * Hand finished sub-agents' reports to their parents, and start a parent that was only
 * waiting for them. Each report moves in its own transaction, which locks the parent
 * before the sub-agent: the same order as archiving or deleting a parent.
 */
export async function deliverAgentReports(pool: pg.Pool, limit = 50): Promise<number> {
  const pending = await pool.query<{ id: string; parent_task_id: string }>(
    `SELECT id, parent_task_id FROM tasks WHERE agent_report IS NOT NULL
     ORDER BY updated_at LIMIT $1`,
    [limit],
  );
  let delivered = 0;
  for (const { id, parent_task_id } of pending.rows) {
    delivered += await transaction(pool, async (db) => {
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
      await insertEvent(db, parent.id, "user.message", {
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
      await wakeForAgents(db, parent);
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
export async function wakeForAgents(db: Db, task: TaskRow): Promise<boolean> {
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
  await requeue(db, task.id);
  return true;
}
