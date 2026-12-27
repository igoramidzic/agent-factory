/**
 * The chats' service: what it does now, what failed and how much it is used. Chats are private, so
 * nothing here selects a title, message, answer, document or any other text that people or the
 * agent wrote. What is left is who, when, which model, how long, how many tokens and which failure.
 */

import {
  feedbackRatings,
  turnFailureMessage,
  type ExecutionResult,
  type FeedbackRating,
} from "@af/core";
import type { Database } from "./database";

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
  /** Of its chat. The service's log has the same. */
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
  /** Until the first word of the model. */
  firstMilliseconds: number | null;
  tokens: Tokens | null;
}

export interface Tokens {
  /** All that the model read, and how much of it came from the provider's cache. */
  input: number;
  cached: number;
  output: number;
}

export interface Failures {
  days: number;
  answered: number;
  failed: number;
  stopped: number;
  /** The last 24 hours, and the two weeks before them to compare with. */
  day: { ended: number; failed: number };
  usual: { ended: number; failed: number };
  reasons: { kind: FailureKind; count: number; people: number; lastAt: Date }[];
  /** Half of the answers took so long at most, and 19 of 20. */
  speed: { total: Spread; first: Spread; queue: Spread };
  commands: {
    count: number;
    /** They could not be run. A command that ended with an error of its own is not one of them. */
    failures: { failure: NonNullable<ExecutionResult["failure"]>; count: number }[];
    /** From the request until it could start. */
    wait: Spread;
  };
  pushes: { published: number; blocked: number; uncertain: number; stopped: number };
}

/** In milliseconds. Null: there is nothing to measure. */
export interface Spread {
  half: number | null;
  most: number | null;
}

export interface Usage {
  days: UsageDay[];
  /** `newChats`: how many of the chats began in this time. `everybody`: all who have an account. */
  totals: UsageCounts & { newChats: number; everybody: number };
  people: (UsageCounts & { id: string; person: string; email: string; lastAt: Date })[];
  /** By the model that a chat uses now. Null: the service's default. */
  models: (UsageCounts & { model: string | null })[];
  side: { answers: number; tokens: number };
  ratings: Record<FeedbackRating, number>;
}

export interface UsageCounts extends Tokens {
  people: number;
  chats: number;
  turns: number;
  failed: number;
}

export interface UsageDay extends UsageCounts {
  /** In the time zone of the viewer, as `2026-01-31`. */
  day: string;
  stopped: number;
}

const CHAT = `t.options->>'workflow'='conversation'`;
const ENDED = `('task.completed','task.failed','task.cancelled')`;
const OUTCOME = `CASE e.type WHEN 'task.completed' THEN 'answered' WHEN 'task.failed' THEN 'failed'
  ELSE 'stopped' END`;
const PAGE = 50;
const PEOPLE = 500;

type Query = Parameters<Parameters<Database["read"]>[1]>[0];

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
         (p.timing->>'firstTokenMs')::int AS "firstMilliseconds",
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

/** The turns that ended in the last `$1` days, with what the service noted of each. */
const RECENT = `ended AS MATERIALIZED (
  SELECT t.id,coalesce(t.parent_task_id,t.id) AS chat,t.requester_id AS person,
    t.options->>'model' AS model,e.created_at AS at,${OUTCOME} AS outcome,p.error,
    coalesce((p.usage->>'inputTokens')::bigint,0) AS input,
    coalesce((p.usage->>'cachedInputTokens')::bigint,0) AS cached,
    coalesce((p.usage->>'outputTokens')::bigint,0) AS output,
    (p.timing->>'totalMs')::int AS total,(p.timing->>'firstTokenMs')::int AS first,
    (p.timing->>'queueMs')::int AS queue
  FROM tasks t JOIN task_events e ON e.task_id=t.id AND e.type IN ${ENDED}
    CROSS JOIN LATERAL jsonb_to_record(e.payload) AS p(usage jsonb,timing jsonb,error text)
  WHERE t.updated_at>=now()-make_interval(days => $1) AND ${CHAT}
    AND e.created_at>=now()-make_interval(days => $1))`;
const spread = (column: string, name: string) =>
  `(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${column}))::int AS "${name}Half",
   (percentile_cont(0.95) WITHIN GROUP (ORDER BY ${column}))::int AS "${name}Most"`;
/** What the last day is compared with. */
const USUAL_DAYS = 14;

/** What went wrong lately, and how long people wait. */
export function failures(database: Database, days: number): Promise<Failures> {
  return database.read("chats", async (db) => {
    const { rows: sums } = await db.query<Record<string, number | null>>(
      `WITH ${RECENT} SELECT (count(*) FILTER (WHERE outcome='answered'))::int AS answered,
         (count(*) FILTER (WHERE outcome='failed'))::int AS failed,
         (count(*) FILTER (WHERE outcome='stopped'))::int AS stopped,
         ${spread("total", "total")},${spread("first", "first")},${spread("queue", "queue")}
       FROM ended`,
      [days],
    );
    const sum = sums[0]!;
    const { rows: reasons } = await db.query<{
      error: string | null;
      person: string;
      count: number;
      lastAt: Date;
    }>(
      `WITH ${RECENT} SELECT error,person,count(*)::int AS count,max(at) AS "lastAt" FROM ended
       WHERE outcome='failed' GROUP BY error,person`,
      [days],
    );
    return {
      days,
      answered: sum.answered ?? 0,
      failed: sum.failed ?? 0,
      stopped: sum.stopped ?? 0,
      ...(await comparison(db)),
      reasons: byKind(reasons),
      speed: {
        total: { half: sum.totalHalf ?? null, most: sum.totalMost ?? null },
        first: { half: sum.firstHalf ?? null, most: sum.firstMost ?? null },
        queue: { half: sum.queueHalf ?? null, most: sum.queueMost ?? null },
      },
      commands: await commands(db, days),
      pushes: await pushes(db, days),
    };
  });
}

/** The same failure can come with several texts, such as how often the service stopped. */
function byKind(rows: { error: string | null; person: string; count: number; lastAt: Date }[]) {
  const kinds = new Map<FailureKind, { count: number; people: Set<string>; lastAt: Date }>();
  for (const { error, person, count, lastAt } of rows) {
    const kind = failureKind(error);
    const known = kinds.get(kind) ?? { count: 0, people: new Set<string>(), lastAt };
    known.count += count;
    known.people.add(person);
    if (lastAt > known.lastAt) known.lastAt = lastAt;
    kinds.set(kind, known);
  }
  return [...kinds]
    .map(([kind, { count, people, lastAt }]) => ({ kind, count, people: people.size, lastAt }))
    .sort((a, b) => b.count - a.count);
}

/** What the overview says about the chats. */
export interface ChatSummary {
  working: number;
  waiting: number;
  lost: number;
  /** Since when the first in line waits. */
  waitingSince: Date | null;
  day: Failures["day"] & { people: number };
  usual: Failures["usual"];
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
async function comparison(db: Query): Promise<Pick<Failures, "day" | "usual">> {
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

async function commands(db: Query, days: number): Promise<Failures["commands"]> {
  const { rows } = await db.query<{
    failure: NonNullable<ExecutionResult["failure"]> | null;
    count: number;
  }>(
    `SELECT result->>'failure' AS failure,count(*)::int AS count FROM conversation_executions
     WHERE created_at>=now()-make_interval(days => $1) AND completed_at IS NOT NULL
     GROUP BY 1 ORDER BY 2 DESC`,
    [days],
  );
  const { rows: waits } = await db.query<{ waitHalf: number | null; waitMost: number | null }>(
    `SELECT ${spread("extract(epoch FROM claimed_at-created_at)*1000", "wait")}
     FROM conversation_executions
     WHERE created_at>=now()-make_interval(days => $1) AND claimed_at IS NOT NULL`,
    [days],
  );
  return {
    count: rows.reduce((sum, { count }) => sum + count, 0),
    // Whoever stopped a chat wanted its command to end.
    failures: rows.flatMap(({ failure, count }) =>
      failure && failure !== "cancelled" ? [{ failure, count }] : [],
    ),
    wait: { half: waits[0]?.waitHalf ?? null, most: waits[0]?.waitMost ?? null },
  };
}

async function pushes(db: Query, days: number): Promise<Failures["pushes"]> {
  const { rows } = await db.query<Failures["pushes"]>(
    `SELECT (count(*) FILTER (WHERE phase='published'))::int AS published,
       (count(*) FILTER (WHERE phase='blocked'))::int AS blocked,
       (count(*) FILTER (WHERE phase IN ('uncertain','missing')))::int AS uncertain,
       (count(*) FILTER (WHERE phase='stopped'))::int AS stopped
     FROM (SELECT receipt->>'phase' AS phase,receipt->>'updatedAt' AS at
       FROM private_publications) p
     WHERE at>=to_char((now()-make_interval(days => $1)) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS')`,
    [days],
  );
  return rows[0]!;
}

const COUNTS = `count(DISTINCT person)::int AS people,count(DISTINCT chat)::int AS chats,
  (count(DISTINCT chat) FILTER (WHERE fresh))::int AS "newChats",
  count(*)::int AS turns,(count(*) FILTER (WHERE outcome='failed'))::int AS failed,
  (count(*) FILTER (WHERE outcome='stopped'))::int AS stopped,
  sum(input)::float8 AS input,sum(cached)::float8 AS cached,sum(output)::float8 AS output`;

type Counted = UsageCounts & { stopped: number; newChats: number };

/** How much the chats are used, by day, person and model. */
export function usage(
  database: Database,
  { days, zone }: { days: number; zone: string },
): Promise<Usage> {
  return database.read("chats", async (db) => {
    const { rows } = await db.query<
      Counted & {
        by: number;
        day: string | null;
        person: string | null;
        model: string | null;
        lastAt: Date;
      }
    >(
      `WITH ${RECENT} SELECT grouping(day,person,model) AS by,day,person,model,${COUNTS},
         max(at) AS "lastAt"
       FROM (SELECT e.*,to_char(e.at AT TIME ZONE $2,'YYYY-MM-DD') AS day,
           t.created_at>=now()-make_interval(days => $1) AS fresh
         FROM ended e JOIN tasks t ON t.id=e.chat) e
       GROUP BY GROUPING SETS ((day),(person),(model),()) ORDER BY turns DESC`,
      [days, zone],
    );
    const { rows: people } = await db.query<{ id: string; person: string; email: string }>(
      `SELECT id,display_name AS person,email FROM users WHERE id=ANY($1::uuid[])`,
      [rows.flatMap(({ by, person }) => (by === 5 && person ? [person] : []))],
    );
    const { rows: others } = await db.query<Record<"everybody" | "answers" | "tokens", number>>(
      `SELECT (SELECT count(*) FROM users)::int AS everybody,count(*)::int AS answers,
         coalesce(sum(tokens),0)::float8 AS tokens
       FROM side_chat_turns WHERE created_at>=now()-make_interval(days => $1)`,
      [days],
    );
    const { rows: ratings } = await db.query<{ rating: FeedbackRating; count: number }>(
      `SELECT rating,count(*)::int AS count FROM chat_feedback
       WHERE updated_at>=now()-make_interval(days => $1) GROUP BY 1`,
      [days],
    );
    const { everybody, answers, tokens } = others[0]!;
    // Which of the three a row is grouped by, as `grouping` tells it.
    const [byDay, byPerson, byModel, all] = [3, 5, 6, 7].map((by) =>
      rows.filter((row) => row.by === by),
    ) as [typeof rows, typeof rows, typeof rows, typeof rows];
    const names = new Map(people.map((entry) => [entry.id, entry]));
    return {
      days: daysUntilNow(days, zone).map((day) => {
        const row = byDay.find((row) => row.day === day);
        return { day, ...counts(row), stopped: row?.stopped ?? 0 };
      }),
      totals: { ...counts(all[0]), newChats: all[0]?.newChats ?? 0, everybody },
      people: byPerson.slice(0, PEOPLE).flatMap((row) => {
        const known = names.get(row.person!);
        return known ? [{ ...known, ...counts(row), lastAt: row.lastAt }] : [];
      }),
      models: byModel.map((row) => ({ model: row.model, ...counts(row) })),
      side: { answers, tokens },
      ratings: Object.fromEntries(
        feedbackRatings.map((rating) => [
          rating,
          ratings.find((row) => row.rating === rating)?.count ?? 0,
        ]),
      ) as Record<FeedbackRating, number>,
    };
  });
}

const counts = (row: Partial<UsageCounts> | undefined): UsageCounts => ({
  people: row?.people ?? 0,
  chats: row?.chats ?? 0,
  turns: row?.turns ?? 0,
  failed: row?.failed ?? 0,
  input: row?.input ?? 0,
  cached: row?.cached ?? 0,
  output: row?.output ?? 0,
});

/** The last days in a time zone, today included. The first one is not whole. */
export function daysUntilNow(days: number, zone: string, now = Date.now()): string[] {
  const inZone = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  const DAY = 86_400_000;
  const [first, last] = [inZone(now - days * DAY), inZone(now)];
  const all: string[] = [];
  for (let at = Date.parse(first); at <= Date.parse(last); at += DAY)
    all.push(new Date(at).toISOString().slice(0, 10));
  return all;
}
