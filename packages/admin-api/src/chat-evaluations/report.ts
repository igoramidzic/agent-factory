/**
 * What an evaluation says to whoever decides about the chats, by itself and beside another one. The
 * pages only put it into words.
 */

import { AREAS, isLong, TEST_CHATS, type Quality } from "@af/chat-cases";
import type { Database, Query } from "../database";
import { ENOUGH, grouped, sum } from "../evaluations/score";
import { compareChats, sharedBy, type ChatComparison, type ChatRef } from "./comparison";
import {
  evaluationIn,
  partsOf,
  type ChatEvaluation,
  type ChatEvaluationDetail,
  type ShortResult,
} from "./evaluations";
import { judgesIn, SAMPLED, type ChatJudge } from "./grading";
import type { ChatArea, ChatRow, ChatTool } from "./results";
import { itemsOf, paceOf, type ChatPace, type ChatScore, type ChatShare } from "./score";
import { hasTables, trialsWhere, type ChatObstacle, type ChatTrial } from "./trials";

/** An evaluation as a report names it. Who started it is nobody's business there. */
export type ReportedChats = Omit<ChatEvaluation, "startedBy" | "stopped"> & {
  chats: { short: number; long: number };
};

/** What did not hold in a long chat, with all tries in which it did not. */
export interface ChatMiss {
  test: string;
  title: string;
  text: string;
  quality: Quality;
  by: "test" | "judge";
  because: string;
  /** The last try in which it did not hold. */
  trial: string;
  /** Tries in which it did not hold, of all that say something. */
  tries: ChatShare;
}

/** How far the grades can be trusted that the score is made of. */
export interface ChatJudgeTrust {
  model: string;
  /** The model that answered also graded, so these are its own chats. */
  itself: boolean;
  /** What it made of chats whose grade is known, told the same as here. Null: it was not tried. */
  tested: ChatJudge["result"] | null;
  /** Grades picked at random that a person has looked at, and those where both said the same. */
  sample: ChatShare & {
    /** How many were picked. */
    size: number;
  };
}

export interface ChatReport {
  evaluation: ReportedChats;
  /** Null: it has no short chats. */
  short:
    | (ShortResult & {
        areas: (ChatShare & { id: ChatArea; name: string })[];
        /** Those that are broken or not steady, the broken ones first. */
        wrong: ChatRow[];
        tools: ChatTool[];
      })
    | null;
  /** Null: none of its long chats is graded. */
  long: {
    score: ChatScore;
    pace: ChatPace | null;
    rows: (Pick<ChatRow, "id" | "title" | "state"> & { right: ChatShare; met: ChatShare })[];
    missed: ChatMiss[];
    /** How often a chat was held anew because the person was not played properly. */
    recast: number;
  } | null;
  judge: ChatJudgeTrust | null;
  /** Test chats that something else kept from a result. They do not count. */
  obstacles: { reason: ChatObstacle; chats: number }[];
  /** How many test chats there are of each kind. */
  there: { short: number; long: number };
}

/** An evaluation to choose from. */
export type ChatEvaluationRef = Pick<
  ChatEvaluation,
  "id" | "name" | "createdAt" | "model" | "person" | "judge"
> & { finished: boolean; chats: { short: number; long: number } };

export interface ChatReportAnswer {
  /** All evaluations with test chats, the newest first. */
  evaluations: ChatEvaluationRef[];
  /** Null: there is no evaluation yet, or none of its test chats is over. */
  report: ChatReport | null;
}

export interface NamedChatRef extends ChatRef {
  title: string;
}
/** `next` beside `base`, on what both have held. */
export interface ComparedChats extends Omit<ChatComparison, "only"> {
  base: ReportedChats;
  next: ReportedChats;
  only: { base: NamedChatRef[]; next: NamedChatRef[] };
}

export interface ChatComparisonAnswer {
  /** All evaluations with test chats, the newest first, with what each shares with `chosen`. */
  evaluations: (ChatEvaluationRef & { shared: number })[];
  /** The one that is compared. Null: there is no evaluation yet. */
  chosen: string | null;
  /**
   * With another one, whichever of the two is older as `base`. Null: there is no other one that shares
   * enough with it, and nobody chose one.
   */
  comparison: ComparedChats | null;
}

const TITLES = new Map(TEST_CHATS.map(({ id, title }) => [id, title]));
const LONG = TEST_CHATS.filter(isLong).map(({ id }) => id);
const titleOf = (id: string) => TITLES.get(id) ?? id;

const reported = ({
  startedBy: _,
  stopped: __,
  rows,
  tools: ___,
  seconds: ____,
  short: _____,
  long: ______,
  judged: _______,
  trials: ________,
  ...evaluation
}: ChatEvaluationDetail): ReportedChats => ({
  ...evaluation,
  chats: {
    short: rows.filter(({ long }) => !long).length,
    long: rows.filter(({ long }) => long).length,
  },
});

async function refs(db: Query): Promise<ChatEvaluationRef[]> {
  const { rows } = await db.query<ChatEvaluationRef>(
    `SELECT e.id,e.name,e.created_at AS "createdAt",e.model,e.person,e.judge,c.finished,
       jsonb_build_object('short',c.short,'long',c.long) AS chats
     FROM evaluations e CROSS JOIN LATERAL (
       SELECT bool_and(t.status IN ('done','failed')) AS finished,
         count(DISTINCT t.test) FILTER (WHERE t.test=ANY($1)) AS long,
         count(DISTINCT t.test) FILTER (WHERE NOT t.test=ANY($1)) AS short
       FROM trials t WHERE t.evaluation_id=e.id) c
     WHERE e.kind='chats' ORDER BY e.created_at DESC,e.id`,
    [LONG],
  );
  return rows;
}
/** The one with this ID, or the newest one that is over. */
const chosenIn = (evaluations: ChatEvaluationRef[], id: string | undefined) =>
  id
    ? evaluations.find((one) => one.id === id)
    : (evaluations.find(({ finished }) => finished) ?? evaluations[0]);

/** What did not hold, the same thing of one test chat together, the most frequent first. */
function missesOf(trials: ChatTrial[]): ChatMiss[] {
  const said = trials.flatMap((trial) => itemsOf(trial).map((item) => ({ ...item, trial })));
  return [...grouped(said, ({ trial, text }) => `${trial.test} ${text}`).values()]
    .flatMap((all) => {
      const sure = all.filter(({ verdict }) => verdict !== "unclear");
      const missed = sure.filter(({ verdict }) => verdict === "missed");
      const last = missed.at(-1);
      if (!last) return [];
      const { text, quality, by, because, trial } = last;
      return [
        {
          test: trial.test,
          title: titleOf(trial.test),
          text,
          quality,
          by,
          because: because ?? "",
          trial: trial.id,
          tries: { count: missed.length, of: sure.length },
        },
      ];
    })
    .sort((a, b) => b.tries.count / b.tries.of - a.tries.count / a.tries.of);
}

async function trustIn(
  db: Query,
  { id, model, judge }: ChatEvaluation,
  trials: ChatTrial[],
): Promise<ChatJudgeTrust | null> {
  const roles = trials.findLast((trial) => trial.roles)?.roles;
  if (!judge) return null;
  const tried = (await judgesIn(db)).find((one) => one.model === judge && one.roles === roles);
  const { rows } = await db.query<ChatJudgeTrust["sample"]>(
    `SELECT count(*)::int AS size,(count(*) FILTER (WHERE g.ruling IS NOT NULL))::int AS of,
       (count(*) FILTER (WHERE g.ruling=g.verdict))::int AS count
     FROM (${SAMPLED("$1")}) g`,
    [id],
  );
  return {
    model: judge,
    itself: judge === model,
    tested: tried?.result ?? null,
    sample: rows[0] ?? { size: 0, of: 0, count: 0 },
  };
}

function reportFrom(
  evaluation: ChatEvaluationDetail,
  trials: ChatTrial[],
  judge: ChatJudgeTrust | null,
): ChatReport {
  const { short, long } = partsOf(trials);
  const rows = evaluation.rows.filter((row) => !row.long);
  const seen = ({ state }: ChatRow) =>
    state !== "skipped" && state !== "unknown" && state !== "open";
  const byTest = grouped(long, ({ test }) => test);
  const failed = trials.filter(({ status }) => status === "failed");
  const score = evaluation.long?.score;
  return {
    evaluation: reported(evaluation),
    short:
      evaluation.short && short.length
        ? {
            ...evaluation.short,
            areas: [...grouped(rows.filter(seen), ({ area }) => area)].map(([area, some]) => ({
              id: area as ChatArea,
              name: AREAS[area as ChatArea],
              count: some.filter(({ state }) => state !== "broken").length,
              of: some.length,
            })),
            wrong: [
              ...rows.filter(({ state }) => state === "broken"),
              ...rows.filter(({ state }) => state === "unsteady"),
            ],
            tools: evaluation.tools,
          }
        : null,
    long: score
      ? {
          score,
          pace: paceOf(long),
          rows: evaluation.rows
            .filter((row) => row.long)
            .map(({ id, title, state, tries }) => {
              const items = (byTest.get(id) ?? [])
                .filter(({ status }) => status === "done")
                .flatMap(itemsOf)
                .filter(({ verdict }) => verdict !== "unclear");
              const over = tries.filter(({ right }) => right !== null);
              return {
                id,
                title,
                state,
                right: { count: over.filter(({ right }) => right).length, of: over.length },
                met: {
                  count: items.filter(({ verdict }) => verdict === "met").length,
                  of: items.length,
                },
              };
            }),
          missed: missesOf(long.filter(({ status }) => status === "done")),
          recast: sum(long.map(({ recast }) => recast)),
        }
      : null,
    judge: score ? judge : null,
    obstacles: [...grouped(failed, ({ reason }) => reason ?? "unknown")].map(([reason, some]) => ({
      reason: reason as ChatObstacle,
      chats: some.length,
    })),
    there: { short: TEST_CHATS.length - LONG.length, long: LONG.length },
  };
}

/** The report on one evaluation, or on the newest one. */
export function chatReportOn(
  database: Database,
  { id, works }: { id?: string | undefined; works: boolean },
): Promise<ChatReportAnswer> {
  return database.read("evaluator", async (db) => {
    if (!(await hasTables(db))) return { evaluations: [], report: null };
    const evaluations = await refs(db);
    const chosen = chosenIn(evaluations, id);
    if (!chosen) return { evaluations, report: null };
    const { evaluation, trials } = await evaluationIn(db, { id: chosen.id, works });
    if (!trials.some(({ status }) => status === "done")) return { evaluations, report: null };
    const judge = await trustIn(db, evaluation, trials);
    return { evaluations, report: reportFrom(evaluation, trials, judge) };
  });
}

/**
 * One evaluation, or the newest one, beside another one. `against`: that other one. Without it, the
 * one that shares the most with it, of those that were graded alike, and the newest of these.
 */
export function chatComparisonOn(
  database: Database,
  { id, against, works }: { id?: string | undefined; against?: string | undefined; works: boolean },
): Promise<ChatComparisonAnswer> {
  return database.read("evaluator", async (db) => {
    const all = (await hasTables(db)) ? await refs(db) : [];
    const chosen = chosenIn(all, id);
    if (!chosen) return { evaluations: [], chosen: null, comparison: null };
    const trials = grouped(
      await trialsWhere(db, "e.kind='chats' AND t.status='done'"),
      ({ evaluation }) => evaluation,
    );
    const mine = trials.get(chosen.id) ?? [];
    const evaluations = all.map((one) => ({
      ...one,
      shared: new Set(sharedBy(trials.get(one.id) ?? [], mine)[0].map(({ test }) => test)).size,
    }));
    const others = evaluations.filter((one) => one.id !== chosen.id);
    const alike = (one: ChatEvaluationRef) =>
      !one.chats.long || !chosen.chats.long
        ? true
        : one.person === chosen.person && one.judge === chosen.judge;
    const other = against
      ? others.find((one) => one.id === against)
      : others
          .filter((one) => one.finished && one.shared >= ENOUGH && alike(one))
          // Equal ones keep their order, the newest first.
          .toSorted((a, b) => b.shared - a.shared)[0];
    if (!other) return { evaluations, chosen: chosen.id, comparison: null };
    // The newer one stands first in the list, and is what somebody thinks of changing to.
    const [newer, older] = all.filter((one) => one.id === chosen.id || one.id === other.id);
    const next = await evaluationIn(db, { id: newer!.id, works });
    const base = await evaluationIn(db, { id: older!.id, works });
    const { only, ...comparison } = compareChats({ next, base });
    const named = (some: ChatRef[]) => some.map((ref) => ({ ...ref, title: titleOf(ref.id) }));
    return {
      evaluations,
      chosen: chosen.id,
      comparison: {
        ...comparison,
        base: reported(base.evaluation),
        next: reported(next.evaluation),
        only: { base: named(only.base), next: named(only.next) },
      },
    };
  });
}
