/** Where people look over the judge's shoulder: what it left to them, and a sample of the rest. */

import { TEST_CHATS } from "@af/chat-cases";
import { z } from "zod";
import type { Database, Query } from "../database";
import { grouped } from "../evaluations/score";
import { listOf, NotFound, PAGE, Refused, type Listed } from "../http";
import { isCurrent, judgedOf, type ChatJudgeResult } from "./judges";
import type { ChatShare } from "./score";
import { GUIDES } from "./trial";
import { hasTables, trialsWhere, type ChatGrade } from "./trials";

/** A grade that a person gave, or should give. */
export interface ChatGradeRow extends ChatGrade {
  trial: string;
  test: string;
  title: string;
  model: string | null;
  judge: string | null;
  /** What the judge was told on top. */
  guide: string | null;
  ruledAt: Date | null;
}

export interface ChatJudge {
  model: string;
  /** What it was told when it was tried. */
  roles: string;
  /** It is told the same now. */
  current: boolean;
  triedAt: Date;
  result: Omit<ChatJudgeResult, "rows">;
}

export interface ChatGrading {
  /** The judge of the newest evaluation. */
  inUse: string | null;
  /** Those that were tried on the chats whose grade is known, the best first. */
  judges: ChatJudge[];
  /** Where the judge was sure and a person looked at it, how often both said the same. */
  people: {
    /** The judge said that it holds. */
    met: ChatShare;
    /** The judge said that it does not. */
    missed: ChatShare;
  };
  /** Requirements that wait for a person. */
  open: number;
}

const OF_CHATS = "g.quality IS NOT NULL";
const TO_RULE = `${OF_CHATS} AND g.ruling IS NULL AND g.verdict='unclear'`;

/**
 * Those that a person should look at to tell how often the judge is right. Chance picks them, or they
 * would only say how it does with the hard ones. Those that it says do not hold are rare and matter
 * most, so that half of them are such. They stay the same while an evaluation does.
 */
const SAMPLE = 20;
export const SAMPLED = (evaluation: string) => `SELECT g.* FROM (
  SELECT g.*,row_number() OVER (PARTITION BY g.verdict ORDER BY md5(g.id::text)) AS turn
  FROM grades g JOIN trials t ON t.id=g.trial_id
  WHERE t.evaluation_id=${evaluation} AND ${OF_CHATS} AND g.verdict<>'unclear') g
  ORDER BY g.turn,g.verdict LIMIT ${SAMPLE}`;

/** The judges that were tried on graded chats, each with its last evaluation. */
export async function judgesIn(db: Query): Promise<ChatJudge[]> {
  const { rows } = await db.query<{ id: string; judge: string; createdAt: Date }>(
    `SELECT DISTINCT ON (e.judge,t.roles) e.id,e.judge,e.created_at AS "createdAt"
     FROM evaluations e JOIN trials t ON t.evaluation_id=e.id AND t.status='done'
     WHERE e.kind='judges' ORDER BY e.judge,t.roles,e.created_at DESC`,
  );
  const { rows: newest } = await db.query<{ roles: string }>(
    `SELECT roles FROM trials WHERE roles IS NOT NULL ORDER BY finished_at DESC NULLS LAST LIMIT 1`,
  );
  const trials = grouped(
    await trialsWhere(db, "t.status='done' AND e.id=ANY($1::uuid[])", [rows.map(({ id }) => id)]),
    ({ evaluation }) => evaluation,
  );
  return rows
    .flatMap(({ id, judge, createdAt }) => {
      const mine = (trials.get(id) ?? []).filter(isCurrent);
      const judged = judgedOf(mine);
      if (!judged) return [];
      const { rows: _, ...result } = judged;
      const roles = mine[0]!.roles!;
      return [
        { model: judge, roles, current: roles === newest[0]?.roles, triedAt: createdAt, result },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        b.result.pairs.count / (b.result.pairs.of || 1) -
          a.result.pairs.count / (a.result.pairs.of || 1),
    );
}

const count = (condition: string) => `(count(*) FILTER (WHERE ${condition}))::int`;

export function chatGrading(database: Database): Promise<ChatGrading> {
  return database.read("evaluator", async (db) => {
    const none = { count: 0, of: 0 };
    if (!(await hasTables(db)))
      return { inUse: null, judges: [], people: { met: none, missed: none }, open: 0 };
    const { rows } = await db.query<{
      inUse: string | null;
      met: number;
      metSame: number;
      missed: number;
      missedSame: number;
      open: number;
    }>(
      `SELECT (SELECT judge FROM evaluations WHERE kind='chats' AND judge IS NOT NULL
           ORDER BY created_at DESC LIMIT 1) AS "inUse",
         ${count("g.ruling IS NOT NULL AND g.verdict='met'")} AS met,
         ${count("g.ruling='met' AND g.verdict='met'")} AS "metSame",
         ${count("g.ruling IS NOT NULL AND g.verdict='missed'")} AS missed,
         ${count("g.ruling='missed' AND g.verdict='missed'")} AS "missedSame",
         ${count(TO_RULE)} AS open
       FROM grades g WHERE ${OF_CHATS}`,
    );
    const { inUse, met, metSame, missed, missedSame, open } = rows[0]!;
    return {
      inUse,
      open,
      people: { met: { count: metSame, of: met }, missed: { count: missedSame, of: missed } },
      judges: await judgesIn(db),
    };
  });
}

export const GRADE_FILTERS = ["open", "sample", "ruled"] as const;
export type ChatGradeFilter = (typeof GRADE_FILTERS)[number];

/**
 * The grades that wait for a person, or those that one has given, the newest first. `sample`: those of
 * one evaluation that chance picked, or of the newest one.
 */
export function listGrades(
  database: Database,
  {
    filter = "open",
    evaluation,
    skip,
  }: { filter?: ChatGradeFilter; evaluation?: string; skip: number },
): Promise<Listed<ChatGradeRow>> {
  return database.read("evaluator", async (db) => {
    if (!(await hasTables(db))) return { total: 0, rows: [] };
    if (filter === "sample" && !evaluation) {
      const { rows } = await db.query<{ id: string }>(
        `SELECT e.id FROM evaluations e WHERE EXISTS (SELECT FROM trials t
           JOIN grades g ON g.trial_id=t.id WHERE t.evaluation_id=e.id AND ${OF_CHATS})
         ORDER BY e.created_at DESC LIMIT 1`,
      );
      evaluation = rows[0]?.id;
    }
    const sampled = filter === "sample";
    const where = sampled ? "true" : filter === "open" ? TO_RULE : "g.ruling IS NOT NULL";
    const { rows } = await db.query<Omit<ChatGradeRow, "title" | "guide"> & { total: number }>(
      `SELECT g.id,g.trial_id AS trial,t.test,e.model,e.judge,g.requirement,g.quality,g.verdict,
         g.because,g.quotes,g.ruling,g.ruled_because AS "ruledBecause",g.ruled_by AS "ruledBy",
         g.ruled_at AS "ruledAt",count(*) OVER ()::int AS total
       FROM ${sampled ? `(${SAMPLED("$2::uuid")})` : "grades"} g JOIN trials t ON t.id=g.trial_id
         JOIN evaluations e ON e.id=t.evaluation_id
       WHERE ${where} ${!sampled && evaluation ? "AND e.id=$2::uuid" : ""}
       ORDER BY ${sampled ? "md5(g.id::text)," : filter === "ruled" ? "g.ruled_at DESC," : ""}
         t.finished_at DESC,g.trial_id,g.position LIMIT ${PAGE} OFFSET $1`,
      [skip, ...(sampled || evaluation ? [evaluation ?? null] : [])],
    );
    const { total, rows: found } = listOf(rows);
    return {
      total,
      rows: found.map((row) => ({
        ...row,
        title: TEST_CHATS.find(({ id }) => id === row.test)?.title ?? row.test,
        guide: GUIDES.get(row.requirement) ?? null,
      })),
    };
  });
}

export const CHAT_RULING = z.strictObject({
  /** Null takes back what a person said, so that the judge's grade counts again. */
  verdict: z.enum(["met", "missed"]).nullable(),
  because: z.string().trim().max(2000),
});

/** What a person says counts in place of what the judge said. */
export const ruleOnGrade = (
  database: Database,
  id: string,
  { verdict, because }: z.output<typeof CHAT_RULING>,
  by: string | null,
): Promise<void> =>
  database.change("evaluator", async (db) => {
    const { rows } = await db.query<{ known: boolean }>(
      "SELECT quality IS NULL AS known FROM grades WHERE id=$1 FOR UPDATE",
      [id],
    );
    const [grade] = rows;
    if (!grade) throw new NotFound("There is no such grade. Its evaluation may be deleted.");
    if (grade.known) throw new Refused("People graded this chat before the judge did.");
    await db.query(
      `UPDATE grades SET ruling=$2::text,ruled_because=$3,ruled_by=$4,
         ruled_at=CASE WHEN $2::text IS NOT NULL THEN now() END WHERE id=$1`,
      [id, verdict, verdict ? because || null : null, verdict ? by : null],
    );
  });
