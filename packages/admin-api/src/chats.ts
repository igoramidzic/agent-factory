/**
 * The chats' service: what it does now and how its turns ended. Chats are private, so
 * nothing here selects a title, message, answer, document or any other text that people or the
 * agent wrote. What is left is who, when, which model, how long, how many tokens and which failure.
 */

import { turnFailureMessage } from "@af/core";
import type { Database, Query } from "./database";
import { PAGE } from "./http";

/** What a chat's process does. The service also runs commands and pushes for its chats. */
export type Doing = "answer" | "command" | "push";
/** `lost`: the process that worked on it went away. Another takes it up again. */
export type ChatState = "working" | "waiting" | "lost";

export interface ActiveChat {
  id: string;
  person: string;
  email: string;
  /** Null: the service's default. */
  model: string | null;
  /** One that a chat's agent started for a part of its work. */
  subagent: boolean;
  doing: Doing;
  state: ChatState;
  since: Date | null;
  /** How often a process went away while it worked on this turn. */
  restarts: number;
}

/** Why a turn failed. `other`: a text that is not one of the service's own, which stays private. */
export type FailureKind =
  | "repository_unreachable"
  | "repository_disconnected"
  | "repository"
  | "output_limit"
  | "malformed_tool_call"
  | "model_request_failed"
  | "context_limit"
  | "timeout"
  | "max_turns"
  | "refusal"
  | "unfinished"
  | "restarts"
  | "publication"
  | "review"
  | "other";

const KINDS: [FailureKind, string][] = [
  ["repository_unreachable", turnFailureMessage("repository_unreachable")],
  ["repository_disconnected", turnFailureMessage("repository_disconnected")],
  ["repository", turnFailureMessage("repository_")],
  ["output_limit", turnFailureMessage("output_limit")],
  ["malformed_tool_call", turnFailureMessage("malformed_tool_call")],
  ["model_request_failed", turnFailureMessage("model_request_failed")],
  ["context_limit", turnFailureMessage("context_limit")],
  ["timeout", turnFailureMessage("timeout")],
  ["max_turns", turnFailureMessage("max_turns")],
  ["refusal", turnFailureMessage("refusal")],
  ["unfinished", turnFailureMessage()],
];

/** Tells the service's own texts apart. No other one leaves this file. */
export function failureKind(error: string | null): FailureKind {
  const known = KINDS.find(([, text]) => text === error);
  if (known) return known[0];
  if (/^The service stopped \d+ times while this chat was working\.$/.test(error ?? ""))
    return "restarts";
  if (error?.startsWith("Could not prepare publication.")) return "publication";
  if (error?.startsWith("Could not finish the review.")) return "review";
  return "other";
}

export type TurnOutcome = "answered" | "failed" | "stopped";
export const TURN_OUTCOMES = ["answered", "failed", "stopped"] as const;

/** One turn of a chat that ended. */
export interface EndedTurn {
  /** Orders the turns, and says where the next page starts. */
  seq: string;
  /** The ID of its chat, which the log of the service has as well. */
  chat: string;
  personId: string;
  person: string;
  email: string;
  model: string | null;
  subagent: boolean;
  at: Date;
  outcome: TurnOutcome;
  failure: FailureKind | null;
  milliseconds: number | null;
  tokens: Tokens | null;
}

export interface Tokens {
  /** All that the model read, and how much of it came from the provider's cache. */
  input: number;
  cached: number;
  output: number;
}

export const CHAT = `t.options->>'workflow'='conversation'`;
const ENDED = `('task.completed','task.failed','task.cancelled')`;
const OUTCOME = `CASE e.type WHEN 'task.completed' THEN 'answered' WHEN 'task.failed' THEN 'failed'
  ELSE 'stopped' END`;

/** The chats that a process works on or that wait for one, the longest first. */
export function activeChats(database: Database): Promise<ActiveChat[]> {
  return database.read("chats", async (db) => {
    const { rows } = await db.query<ActiveChat>(
      `SELECT t.id,u.display_name AS person,u.email,t.options->>'model' AS model,
         t.parent_task_id IS NOT NULL AS subagent,t.attempts AS restarts,
         CASE WHEN t.publication_id IS NOT NULL THEN 'push' WHEN t.execution_id IS NOT NULL
           THEN 'command' ELSE 'answer' END AS doing,
         CASE WHEN t.status='queued' THEN 'waiting' WHEN t.lease_expires_at<=now() THEN 'lost'
           ELSE 'working' END AS state,
         CASE WHEN t.status='queued' THEN t.queued_at ELSE coalesce(x.claimed_at,m.at) END AS since
       FROM tasks t JOIN users u ON u.id=t.requester_id
         LEFT JOIN conversation_executions x ON x.id=t.execution_id
         LEFT JOIN LATERAL (SELECT created_at AS at FROM task_events WHERE task_id=t.id
           AND type IN ('user.message','task.created') ORDER BY seq DESC LIMIT 1) m ON true
       WHERE t.status IN ('queued','running') AND ${CHAT}
       ORDER BY t.status='running' AND t.lease_expires_at>now(),since LIMIT 500`,
    );
    return rows;
  });
}

/** The turns that ended last. */
export function endedTurns(
  database: Database,
  { outcome, person, before }: { outcome?: TurnOutcome; person?: string; before?: string },
): Promise<{ rows: EndedTurn[]; next: string | null }> {
  return database.read("chats", async (db) => {
    const types = {
      answered: ["task.completed"],
      failed: ["task.failed"],
      stopped: ["task.cancelled"],
      all: ["task.completed", "task.failed", "task.cancelled"],
    }[outcome ?? "all"];
    const { rows } = await db.query<
      Omit<EndedTurn, "failure" | "tokens"> & { error: string | null } & Partial<Tokens>
    >(
      `SELECT e.*,p.error,u.display_name AS person,u.email,
         coalesce((p.timing->>'totalMs')::int,
           (extract(epoch FROM e.at-(SELECT m.created_at FROM task_events m WHERE m.task_id=e.chat
             AND m.type IN ('user.message','task.created') AND m.seq<e.seq
             ORDER BY m.seq DESC LIMIT 1))*1000)::int) AS milliseconds,
         (p.usage->>'inputTokens')::bigint::float8 AS input,
         (p.usage->>'cachedInputTokens')::bigint::float8 AS cached,
         (p.usage->>'outputTokens')::bigint::float8 AS output
       FROM (SELECT e.seq,e.task_id AS chat,t.requester_id AS "personId",t.options->>'model' AS model,
             t.parent_task_id IS NOT NULL AS subagent,e.created_at AS at,${OUTCOME} AS outcome
           FROM task_events e JOIN tasks t ON t.id=e.task_id
           WHERE e.type=ANY($1::text[]) AND ${CHAT} AND ($2::uuid IS NULL OR t.requester_id=$2)
             AND ($3::bigint IS NULL OR e.seq<$3)
           ORDER BY e.seq DESC LIMIT ${PAGE + 1}) e
         JOIN users u ON u.id=e."personId"
         CROSS JOIN LATERAL (SELECT p.* FROM task_events x
           CROSS JOIN LATERAL jsonb_to_record(x.payload) AS p(usage jsonb,timing jsonb,error text)
           WHERE x.seq=e.seq) p
       ORDER BY e.seq DESC`,
      [types, person ?? null, before ?? null],
    );
    const page = rows.slice(0, PAGE);
    return {
      next: rows.length > PAGE ? page.at(-1)!.seq : null,
      rows: page.map(({ error, input, cached, output, ...turn }) => ({
        ...turn,
        failure: turn.outcome === "failed" ? failureKind(error) : null,
        tokens:
          typeof input === "number" ? { input, cached: cached ?? 0, output: output ?? 0 } : null,
      })),
    };
  });
}

/**
 * The turns that ended since `$1`, with what the service noted of each. What a chat's agent handed to
 * another one counts for the chat of the person.
 */
export const ENDED_TURNS = `ended AS MATERIALIZED (
  SELECT t.id,coalesce(t.parent_task_id,t.id) AS chat,t.requester_id AS person,
    t.options->>'model' AS model,e.created_at AS at,${OUTCOME} AS outcome,p.error,
    coalesce((p.usage->>'inputTokens')::bigint,0) AS input,
    coalesce((p.usage->>'cachedInputTokens')::bigint,0) AS cached,
    coalesce((p.usage->>'outputTokens')::bigint,0) AS output,
    (p.timing->>'totalMs')::int AS total,(p.timing->>'firstTokenMs')::int AS first,
    (p.timing->>'queueMs')::int AS queue
  FROM tasks t JOIN task_events e ON e.task_id=t.id AND e.type IN ${ENDED}
    CROSS JOIN LATERAL jsonb_to_record(e.payload) AS p(usage jsonb,timing jsonb,error text)
  WHERE t.updated_at>=$1 AND ${CHAT} AND e.created_at>=$1)`;
/** What the last day is compared with. */
const USUAL_DAYS = 14;

/** What the overview says about the chats. */
export interface ChatSummary {
  working: number;
  waiting: number;
  lost: number;
  /** Since when the first in line waits. */
  waitingSince: Date | null;
  /** The last 24 hours, and the two weeks before them to compare with. */
  day: { ended: number; failed: number; people: number };
  usual: { ended: number; failed: number };
}

export async function chatSummary(database: Database): Promise<ChatSummary> {
  const active = await activeChats(database);
  const of = (state: ChatState) => active.filter((chat) => chat.state === state);
  return database.read("chats", async (db) => {
    const { day, usual } = await comparison(db);
    const { rows } = await db.query<{ people: number }>(
      `SELECT count(DISTINCT requester_id)::int AS people FROM tasks t
       WHERE updated_at>now()-interval '1 day' AND ${CHAT} AND EXISTS (SELECT FROM task_events e
         WHERE e.task_id=t.id AND e.type IN ${ENDED} AND e.created_at>now()-interval '1 day')`,
    );
    return {
      working: of("working").length,
      waiting: of("waiting").length,
      lost: of("lost").length,
      waitingSince: of("waiting")[0]?.since ?? null,
      day: { ...day, people: rows[0]?.people ?? 0 },
      usual,
    };
  });
}

/** How many turns failed in the last day, and in the time before it. */
async function comparison(db: Query) {
  const { rows } = await db.query<{ recent: boolean; ended: number; failed: number }>(
    `SELECT e.created_at>now()-interval '1 day' AS recent,count(*)::int AS ended,
       (count(*) FILTER (WHERE e.type='task.failed'))::int AS failed
     FROM tasks t JOIN task_events e ON e.task_id=t.id AND e.type IN ('task.completed','task.failed')
     WHERE t.updated_at>=now()-make_interval(days => $1) AND ${CHAT}
       AND e.created_at>=now()-make_interval(days => $1)
     GROUP BY 1`,
    [USUAL_DAYS + 1],
  );
  const of = (recent: boolean) => {
    const row = rows.find((row) => row.recent === recent);
    return { ended: row?.ended ?? 0, failed: row?.failed ?? 0 };
  };
  return { day: of(true), usual: of(false) };
}
