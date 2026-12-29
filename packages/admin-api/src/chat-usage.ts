/** How much the chats are used, by whom, for what, and whether people come back. */

import { feedbackRatings, type FeedbackRating, type FeedbackReason } from "@af/core";
import { CHAT, ENDED_TURNS, type Tokens } from "./chats";
import type { Database, Query } from "./database";
import { periodOf, spanOf, type Span, type Time, type TimeUnit } from "./time";

export type Ratings = Record<FeedbackRating, number>;

export interface UsageCounts extends Tokens {
  people: number;
  chats: number;
  turns: number;
  failed: number;
}

export interface UsagePeriod extends UsageCounts {
  start: string;
  stopped: number;
  /** Those of the people whose first chat began in it. */
  newPeople: number;
  ratings: Ratings;
}

export interface UsageTotals extends UsageCounts {
  newPeople: number;
  /** How many of the chats began in this time. */
  newChats: number;
  ratings: Ratings;
}

export interface Usage {
  unit: TimeUnit;
  periods: UsagePeriod[];
  totals: UsageTotals;
  before: UsageTotals;
  /** All who have an account. */
  everybody: number;
  /** When turns ended, where the viewer is. `weekday`: 1 is Monday. Hours without any are left out. */
  hours: { weekday: number; hour: number; turns: number }[];
  people: (UsageCounts & { id: string; person: string; email: string; lastAt: Date })[];
  /** By the model that a chat uses now. Null: the service's default. */
  models: (UsageCounts & { model: string | null })[];
  side: { answers: number; tokens: number };
  /** What people chose where an answer was not good. */
  reasons: { reason: FeedbackReason; count: number }[];
}

const PEOPLE = 500;

/** When each person started their first chat. */
const FIRST = `firsts AS (SELECT requester_id AS person,min(created_at) AS first_at FROM tasks t
  WHERE ${CHAT} GROUP BY 1)`;
const COUNTS = `count(DISTINCT person)::int AS people,count(DISTINCT chat)::int AS chats,
  count(*)::int AS turns,(count(*) FILTER (WHERE outcome='failed'))::int AS failed,
  (count(*) FILTER (WHERE outcome='stopped'))::int AS stopped,
  sum(input)::float8 AS input,sum(cached)::float8 AS cached,sum(output)::float8 AS output`;
/** For a time that begins at `since`. */
const fresh = (since: string) => `
  (count(DISTINCT person) FILTER (WHERE first_at>=${since}))::int AS "newPeople",
  (count(DISTINCT chat) FILTER (WHERE began>=${since}))::int AS "newChats"`;
const TURNS = `(SELECT e.*,f.first_at,t.created_at AS began FROM ended e
  JOIN tasks t ON t.id=e.chat JOIN firsts f USING (person)) e`;

type Counted = UsageCounts & { stopped: number; newPeople: number; newChats: number };

export function usage(database: Database, time: Time): Promise<Usage> {
  return database.read("chats", async (db) => {
    const { unit, zone } = time;
    const span = await spanOf(db, time);
    const { since, before, starts } = span;
    const { rows } = await db.query<
      Counted & {
        by: "period" | "hour" | "person" | "model" | "all";
        period: string;
        weekday: number;
        hour: number;
        person: string;
        model: string | null;
        lastAt: Date;
        newInPeriod: number;
      }
    >(
      `WITH ${ENDED_TURNS},${FIRST}
       SELECT CASE WHEN grouping(period)=0 THEN 'period' WHEN grouping(hour)=0 THEN 'hour'
           WHEN grouping(person)=0 THEN 'person' WHEN grouping(model)=0 THEN 'model'
           ELSE 'all' END AS by,period,weekday,hour,person,model,${COUNTS},max(at) AS "lastAt",
         (count(DISTINCT person) FILTER (WHERE ${periodOf("first_at", unit, "$2")}=period))::int
           AS "newInPeriod",${fresh("$1")}
       FROM (SELECT e.*,${periodOf("at", unit, "$2")} AS period,
           extract(isodow FROM at AT TIME ZONE $2)::int AS weekday,
           extract(hour FROM at AT TIME ZONE $2)::int AS hour FROM ${TURNS}) e
       GROUP BY GROUPING SETS ((period),(weekday,hour),(person),(model),())
       ORDER BY turns DESC,person,model`,
      [since, zone],
    );
    const of = (by: (typeof rows)[number]["by"]) => rows.filter((row) => row.by === by);
    const { rows: earlier } = await db.query<Counted>(
      `WITH ${ENDED_TURNS},${FIRST} SELECT ${COUNTS},${fresh("$1")} FROM ${TURNS} WHERE at<$2`,
      [before.since, before.until],
    );
    const ratings = await rated(db, span, time);
    const { rows: people } = await db.query<{ id: string; person: string; email: string }>(
      `SELECT id,display_name AS person,email FROM users WHERE id=ANY($1::uuid[])`,
      [of("person").map(({ person }) => person)],
    );
    const names = new Map(people.map((entry) => [entry.id, entry]));
    const { rows: others } = await db.query<Record<"everybody" | "answers" | "tokens", number>>(
      `SELECT (SELECT count(*) FROM users)::int AS everybody,count(*)::int AS answers,
         coalesce(sum(tokens),0)::float8 AS tokens
       FROM side_chat_turns WHERE created_at>=$1`,
      [since],
    );
    const { everybody, answers, tokens } = others[0]!;
    const total = (row: Counted | undefined, ratings: Ratings): UsageTotals => ({
      ...counts(row),
      newPeople: row?.newPeople ?? 0,
      newChats: row?.newChats ?? 0,
      ratings,
    });
    const byPeriod = new Map(of("period").map((row) => [row.period, row]));
    return {
      unit,
      periods: starts.map((start) => {
        const row = byPeriod.get(start);
        return {
          start,
          ...counts(row),
          stopped: row?.stopped ?? 0,
          newPeople: row?.newInPeriod ?? 0,
          ratings: ratings.periods.get(start) ?? noRatings(),
        };
      }),
      totals: total(of("all")[0], ratings.now),
      before: total(earlier[0], ratings.before),
      everybody,
      hours: of("hour").map(({ weekday, hour, turns }) => ({ weekday, hour, turns })),
      people: of("person")
        .slice(0, PEOPLE)
        .flatMap((row) => {
          const known = names.get(row.person);
          return known ? [{ ...known, ...counts(row), lastAt: row.lastAt }] : [];
        }),
      models: of("model").map((row) => ({ model: row.model, ...counts(row) })),
      side: { answers, tokens },
      reasons: ratings.reasons,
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

const noRatings = (): Ratings =>
  Object.fromEntries(feedbackRatings.map((rating) => [rating, 0])) as Ratings;

/** What people thought of the answers. What they wrote about it stays private. */
async function rated(db: Query, { since, before }: Span, { unit, zone }: Time) {
  const { rows } = await db.query<{ period: string | null; rating: FeedbackRating; count: number }>(
    `SELECT CASE WHEN updated_at>=$1 THEN ${periodOf("updated_at", unit, "$4")} END AS period,
       rating,count(*)::int AS count FROM chat_feedback
     WHERE updated_at>=$2 AND (updated_at<$3 OR updated_at>=$1) GROUP BY 1,2`,
    [since, before.since, before.until, zone],
  );
  const [now, earlier] = [noRatings(), noRatings()];
  const periods = new Map<string, Ratings>();
  for (const { period, rating, count } of rows) {
    (period === null ? earlier : now)[rating] += count;
    if (period === null) continue;
    const ratings = periods.get(period) ?? noRatings();
    ratings[rating] += count;
    periods.set(period, ratings);
  }
  const { rows: reasons } = await db.query<{ reason: FeedbackReason; count: number }>(
    `SELECT reason,count(*)::int AS count FROM chat_feedback,unnest(reasons) AS reason
     WHERE updated_at>=$1 AND rating<>'good' GROUP BY 1 ORDER BY 2 DESC,1`,
    [since],
  );
  return { now, before: earlier, periods, reasons };
}

/** What a chat can come to, in the usual order. Not every one means to change something. */
export const STEPS = ["used", "command", "changed", "requested"] as const;
export type Step = (typeof STEPS)[number];

/** What people can use besides the chat itself. */
export const FEATURES = [
  "documents",
  "agents",
  "index",
  "jira",
  "web",
  "skills",
  "memory",
  "files",
  "side",
  "projects",
  "shares",
] as const;
export type Feature = (typeof FEATURES)[number];

export interface Adoption {
  /** Of the chats that were used in this time, those that came to each step, whenever that was. */
  steps: { step: Step; chats: number; people: number }[];
  /** Of the same chats, those with each feature. The most used is first, and all are there. */
  features: { feature: Feature; chats: number; people: number }[];
  /**
   * By the week in which people started their first chat, the oldest first: how many of them used the
   * chats in that week, the next one and so on, up to now.
   */
  cohorts: { start: string; people: number; active: number[] }[];
}

const COHORTS = 8;
/** What the agent's tools say about a chat. */
const TOOLS: [Feature, string][] = [
  ["agents", "tool='spawn_agent'"],
  ["index", "tool IN ('search_codebase_index','describe_repository','find_references')"],
  ["jira", "tool LIKE 'jira\\_%'"],
  ["web", "tool LIKE 'web\\_%'"],
  ["skills", "tool='read_skill'"],
  ["memory", "tool='update_memory'"],
];

/** What people do with the chats. It reads more than the numbers do, so it is asked for by itself. */
export function adoption(database: Database, time: Time): Promise<Adoption> {
  return database.read("chats", async (db) => {
    const { since } = await spanOf(db, time);
    const { rows } = await db.query<{ what: Step | Feature; chats: number; people: number }>(
      `WITH used AS MATERIALIZED (SELECT DISTINCT coalesce(t.parent_task_id,t.id) AS chat,
           t.requester_id AS person FROM tasks t WHERE t.updated_at>=$1 AND ${CHAT}
           AND EXISTS (SELECT FROM task_events e WHERE e.task_id=t.id AND e.created_at>=$1
             AND e.type IN ('task.completed','task.failed','task.cancelled'))),
         -- The chat itself, and the parts of its work that its agent handed on.
         parts AS MATERIALIZED (SELECT t.id,u.chat,u.person FROM used u
           JOIN tasks t ON t.id=u.chat OR t.parent_task_id=u.chat),
         tools AS MATERIALIZED (SELECT DISTINCT p.chat,p.person,e.payload->>'tool' AS tool
           FROM parts p JOIN task_events e ON e.task_id=p.id AND e.type='agent.tool'
             AND e.payload->>'phase' IS DISTINCT FROM 'finished')
       SELECT what,count(DISTINCT chat)::int AS chats,count(DISTINCT person)::int AS people FROM (
         SELECT 'used' AS what,chat,person FROM used
         UNION ALL SELECT 'command',chat,person FROM parts p
           WHERE EXISTS (SELECT FROM conversation_executions x WHERE x.task_id=p.id)
         UNION ALL SELECT 'changed',chat,person FROM parts p
           WHERE EXISTS (SELECT FROM private_drafts d WHERE d.task_id=p.id AND d.action='edit'
             AND d.completed_at IS NOT NULL AND d.files<>'[]')
         -- One that a chat was started on was there before.
         UNION ALL SELECT 'requested',chat,person FROM parts p
           WHERE EXISTS (SELECT FROM private_publications b WHERE b.task_id=p.id
             AND b.receipt->>'phase'='published' AND b.receipt->'link'->>'url' IS NOT NULL
             AND b.receipt->>'adopted' IS DISTINCT FROM 'true')
         UNION ALL SELECT 'documents',chat,person FROM parts p
           WHERE EXISTS (SELECT FROM documents d WHERE d.task_id=p.id)
         UNION ALL SELECT 'files',chat,person FROM parts p
           WHERE EXISTS (SELECT FROM task_events e JOIN chat_files f ON f.message_seq=e.seq
             WHERE e.task_id=p.id)
         UNION ALL SELECT 'side',chat,person FROM used u
           WHERE EXISTS (SELECT FROM side_chat_turns s WHERE s.task_id=u.chat)
         UNION ALL SELECT 'projects',u.chat,person FROM used u JOIN tasks t ON t.id=u.chat
           WHERE t.project_id IS NOT NULL
         UNION ALL SELECT 'shares',chat,person FROM used u
           WHERE EXISTS (SELECT FROM chat_shares s WHERE s.task_id=u.chat)
         ${TOOLS.map(
           ([feature, which]) =>
             `UNION ALL SELECT '${feature}',chat,person FROM tools WHERE ${which}`,
         ).join("\n")}) w GROUP BY 1`,
      [since],
    );
    const found = (what: Step | Feature) => {
      const row = rows.find((row) => row.what === what);
      return { chats: row?.chats ?? 0, people: row?.people ?? 0 };
    };
    return {
      steps: STEPS.map((step) => ({ step, ...found(step) })),
      features: FEATURES.map((feature) => ({ feature, ...found(feature) })).sort(
        (a, b) => b.people - a.people || b.chats - a.chats,
      ),
      cohorts: await cohorts(db, time.zone),
    };
  });
}

/** Whether people come back. It is always by week: hardly anybody needs the chats every day. */
async function cohorts(db: Query, zone: string): Promise<Adoption["cohorts"]> {
  const { since, starts } = await spanOf(db, { last: COHORTS, unit: "week", zone });
  const { rows } = await db.query<{ start: string; week: string; people: number }>(
    `WITH ${ENDED_TURNS},${FIRST}
     SELECT ${periodOf("first_at", "week", "$2")} AS start,${periodOf("at", "week", "$2")} AS week,
       count(DISTINCT person)::int AS people
     FROM ended JOIN firsts USING (person) WHERE first_at>=$1 GROUP BY 1,2`,
    [since, zone],
  );
  const { rows: sizes } = await db.query<{ start: string; people: number }>(
    `WITH ${FIRST} SELECT ${periodOf("first_at", "week", "$2")} AS start,count(*)::int AS people
     FROM firsts WHERE first_at>=$1 GROUP BY 1`,
    [since, zone],
  );
  return starts.map((start, index) => ({
    start,
    people: sizes.find((row) => row.start === start)?.people ?? 0,
    active: starts
      .slice(index)
      .map((week) => rows.find((row) => row.start === start && row.week === week)?.people ?? 0),
  }));
}
