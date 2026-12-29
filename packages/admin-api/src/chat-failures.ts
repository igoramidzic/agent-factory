/** What goes wrong with the chats, and how long people wait for them. */

import type { ExecutionResult } from "@af/core";
import { ENDED_TURNS, failureKind, type FailureKind } from "./chats";
import type { Database, Query } from "./database";
import {
  periodOf,
  spanOf,
  spread,
  spreadOf,
  trends,
  type Span,
  type Spread,
  type Spreads,
  type Time,
  type TimeUnit,
} from "./time";

export type CommandFailure = NonNullable<ExecutionResult["failure"]>;

/** How often something happened, in all and in each period. */
export interface Cause {
  count: number;
  periods: number[];
}

export interface ChatOutcomes {
  answered: number;
  failed: number;
  stopped: number;
}

/** From the message on: until the agent could start, wrote its first words and was done. */
export interface ChatSpeed {
  queue: Spread;
  first: Spread;
  total: Spread;
}

export interface FailureTotals extends ChatOutcomes, ChatSpeed {
  /** Those who had an answer fail. */
  people: number;
}

export interface Failures {
  unit: TimeUnit;
  periods: (ChatOutcomes & ChatSpeed & { start: string })[];
  totals: FailureTotals;
  before: FailureTotals;
  reasons: (Cause & { kind: FailureKind; people: number; lastAt: Date })[];
  /** By the model that a chat uses now. Null: the service's default. */
  models: (ChatOutcomes & { model: string | null; total: Spread })[];
  commands: {
    count: number;
    /** They could not be run. A command that ended with an error of its own is not one of them. */
    failures: (Cause & { failure: CommandFailure })[];
    /** From the request until it could start. */
    wait: Spread;
  };
  pushes: Pushes;
}

/** `uncertain`: nobody knows whether they arrived. */
export interface Pushes {
  published: number;
  blocked: number;
  uncertain: number;
}

const OUTCOMES = `(count(*) FILTER (WHERE outcome='answered'))::int AS answered,
  (count(*) FILTER (WHERE outcome='failed'))::int AS failed,
  (count(*) FILTER (WHERE outcome='stopped'))::int AS stopped,
  (count(DISTINCT person) FILTER (WHERE outcome='failed'))::int AS people`;
const SPEED = [spread("total", "total"), spread("first", "first"), spread("queue", "queue")].join();

type Summed = ChatOutcomes & { people: number } & Spreads<"total" | "first" | "queue">;

export function failures(database: Database, time: Time): Promise<Failures> {
  return database.read("chats", async (db) => {
    const { unit, zone } = time;
    const span = await spanOf(db, time);
    const { since, before, starts } = span;
    const { rows } = await db.query<
      Summed & { by: "period" | "model" | "all"; period: string; model: string | null }
    >(
      `WITH ${ENDED_TURNS} SELECT CASE WHEN grouping(period)=0 THEN 'period'
           WHEN grouping(model)=0 THEN 'model' ELSE 'all' END AS by,
         period,model,${OUTCOMES},${SPEED}
       FROM (SELECT *,${periodOf("at", unit, "$2")} AS period FROM ended) e
       GROUP BY GROUPING SETS ((period),(model),()) ORDER BY count(*) DESC,model`,
      [since, zone],
    );
    const { rows: earlier } = await db.query<Summed>(
      `WITH ${ENDED_TURNS} SELECT ${OUTCOMES},${SPEED} FROM ended WHERE at<$2`,
      [before.since, before.until],
    );
    const { rows: reasons } = await db.query<{
      error: string | null;
      period: string;
      person: string;
      count: number;
      lastAt: Date;
    }>(
      `WITH ${ENDED_TURNS} SELECT error,${periodOf("at", unit, "$2")} AS period,person,
         count(*)::int AS count,max(at) AS "lastAt" FROM ended
       WHERE outcome='failed' GROUP BY 1,2,3`,
      [since, zone],
    );
    return {
      unit,
      periods: starts.map((start) => {
        const row = rows.find(({ by, period }) => by === "period" && period === start);
        return { start, ...outcomes(row), ...speed(row) };
      }),
      totals: total(rows.find(({ by }) => by === "all")),
      before: total(earlier[0]),
      // The same failure can come with several texts, such as how often the service stopped.
      reasons: trends(
        reasons.map(({ error, period, count, ...more }) => ({
          key: failureKind(error),
          period,
          count,
          more,
        })),
        starts,
      ).map(({ key, count, periods, more }) => ({
        kind: key,
        count,
        periods,
        people: new Set(more.map(({ person }) => person)).size,
        lastAt: new Date(Math.max(...more.map(({ lastAt }) => lastAt.getTime()))),
      })),
      models: rows
        .filter(({ by }) => by === "model")
        .map((row) => ({ model: row.model, ...outcomes(row), total: spreadOf(row, "total") })),
      commands: await commands(db, span, time),
      pushes: await pushes(db, since),
    };
  });
}

const outcomes = (row: ChatOutcomes | undefined): ChatOutcomes => ({
  answered: row?.answered ?? 0,
  failed: row?.failed ?? 0,
  stopped: row?.stopped ?? 0,
});
const speed = (row: Summed | undefined): ChatSpeed => ({
  queue: spreadOf(row, "queue"),
  first: spreadOf(row, "first"),
  total: spreadOf(row, "total"),
});
const total = (row: Summed | undefined): FailureTotals => ({
  ...outcomes(row),
  ...speed(row),
  people: row?.people ?? 0,
});

async function commands(db: Query, { since, starts }: Span, { unit, zone }: Time) {
  const { rows } = await db.query<{ failure: CommandFailure; period: string; count: number }>(
    // Whoever stopped a chat wanted its command to end.
    `SELECT result->>'failure' AS failure,${periodOf("created_at", unit, "$2")} AS period,
       count(*)::int AS count FROM conversation_executions
     WHERE created_at>=$1 AND completed_at IS NOT NULL AND result->>'failure'<>'cancelled'
     GROUP BY 1,2`,
    [since, zone],
  );
  const { rows: sums } = await db.query<{ count: number } & Spreads<"wait">>(
    `SELECT (count(*) FILTER (WHERE completed_at IS NOT NULL))::int AS count,
       ${spread("extract(epoch FROM claimed_at-created_at)*1000", "wait")}
     FROM conversation_executions WHERE created_at>=$1`,
    [since],
  );
  return {
    count: sums[0]!.count,
    failures: trends(
      rows.map(({ failure, period, count }) => ({ key: failure, period, count, more: null })),
      starts,
    ).map(({ key, count, periods }) => ({ failure: key, count, periods })),
    wait: spreadOf(sums[0], "wait"),
  };
}

async function pushes(db: Query, since: Date): Promise<Pushes> {
  const { rows } = await db.query<Pushes>(
    `SELECT (count(*) FILTER (WHERE phase='published'))::int AS published,
       (count(*) FILTER (WHERE phase='blocked'))::int AS blocked,
       (count(*) FILTER (WHERE phase IN ('uncertain','missing')))::int AS uncertain
     FROM (SELECT receipt->>'phase' AS phase FROM private_publications
       WHERE (receipt->>'updatedAt')::timestamptz>=$1
         -- The chat was started on a request that was there.
         AND receipt->>'adopted' IS DISTINCT FROM 'true') p`,
    [since],
  );
  return rows[0]!;
}
