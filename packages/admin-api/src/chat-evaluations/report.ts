/**
 * What an evaluation says to whoever decides about the chats, by itself and beside another one. The
 * pages only put it into words.
 */

import { AREAS, TEST_CHATS, type Quality } from "@af/chat-cases";
import type { Database, Query } from "../database";
import { previewOf, type Preview } from "../evaluations/preview";
import { grouped, sum, type Share } from "../evaluations/statistics";
import { compareChats, type ChatComparison, type ChatRef } from "./comparison";
import {
  evaluationIn,
  type ChatEvaluation,
  type ChatEvaluationDetail,
  type ShortResult,
} from "./evaluations";
import { judgesIn, SAMPLED, type ChatJudge } from "./grading";
import { rankChats, type ChatRanking, type DividingChat, type RankedChats } from "./ranking";
import { chatRefs, LONG, type ChatEvaluationRef } from "./refs";
import { longOnes, shortOnes, type ChatArea, type ChatRow, type ChatTool } from "./results";
import { itemsOf, paceOf, type ChatPace, type ChatScore } from "./score";
import { hasTables, type ChatObstacle, type ChatTrial } from "./trials";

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
  tries: Share;
}

/** How far the grades can be trusted that the score is made of. */
export interface ChatJudgeTrust {
  model: string;
  /** The model that answered also graded, so these are its own chats. */
  itself: boolean;
  /** What it made of chats whose grade is known, told the same as here. Null: it was not tried. */
  tested: ChatJudge["result"] | null;
  /** Grades picked at random that a person has looked at, and those where both said the same. */
  sample: Share & {
    /** How many were picked. */
    size: number;
  };
}

export interface ChatReport {
  evaluation: ReportedChats;
  /** Null: it has no short chats. */
  short:
    | (ShortResult & {
        areas: (Share & { id: ChatArea; name: string })[];
        /** Those that are broken or not steady, the broken ones first. */
        wrong: ChatRow[];
        tools: ChatTool[];
      })
    | null;
  /** Null: none of its long chats is graded. */
  long: {
    score: ChatScore;
    pace: ChatPace | null;
    rows: (Pick<ChatRow, "id" | "title" | "state"> & { right: Share; met: Share })[];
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

export interface NamedChatRef extends ChatRef {
  title: string;
}
/** `next` beside `base`, on what both have held. */
export interface ComparedChats extends Omit<ChatComparison, "only"> {
  base: ReportedChats;
  next: ReportedChats;
  only: { base: NamedChatRef[]; next: NamedChatRef[] };
}

/** Three or four of them, the best in long chats first, on what all have held. */
export interface ComparedMoreChats extends Omit<ChatRanking, "some"> {
  ranked: (RankedChats & { evaluation: ReportedChats })[];
  some: (DividingChat & { title: string })[];
}

/** What a report says of its evaluations: of one, of two, or of more. */
export type ChatContent =
  | { kind: "report"; report: ChatReport }
  | { kind: "comparison"; comparison: ComparedChats }
  | { kind: "ranking"; ranking: ComparedMoreChats };

export type ChatPreview = Preview<ChatEvaluationRef, ChatContent>;

const TITLES = new Map(TEST_CHATS.map(({ id, title }) => [id, title]));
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
  const [short, long] = [shortOnes(trials), longOnes(trials)];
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

type Found = Awaited<ReturnType<typeof evaluationIn>>;

function comparisonIn(next: Found, base: Found): ComparedChats {
  const { only, ...comparison } = compareChats({ next, base });
  const named = (some: ChatRef[]) => some.map((ref) => ({ ...ref, title: titleOf(ref.id) }));
  return {
    ...comparison,
    base: reported(base.evaluation),
    next: reported(next.evaluation),
    only: { base: named(only.base), next: named(only.next) },
  };
}

function rankingIn(all: Found[]): ComparedMoreChats {
  const { ranked, some, ...ranking } = rankChats(all);
  return {
    ...ranking,
    ranked: ranked.map(({ side, ...one }) => ({ ...one, evaluation: reported(side.evaluation) })),
    some: some.map((one) => ({ ...one, title: titleOf(one.id) })),
  };
}

/** How many test chats each evaluation has held that all of these have held as well. */
async function sharedWith(db: Query, ids: string[]): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: string; tests: number }>(
    `SELECT t.evaluation_id AS id,count(DISTINCT t.test)::int AS tests FROM trials t
       JOIN (SELECT test,version FROM trials WHERE evaluation_id=ANY($1::uuid[]) AND status='done'
         GROUP BY 1,2 HAVING count(DISTINCT evaluation_id)=cardinality($1::uuid[])) mine
       ON mine.test=t.test AND mine.version IS NOT DISTINCT FROM t.version
     WHERE t.status='done' GROUP BY 1`,
    [ids],
  );
  return new Map(rows.map(({ id, tests }) => [id, tests]));
}

async function contentIn(
  db: Query,
  [one, other, ...more]: [Found, ...Found[]],
): Promise<ChatContent> {
  if (!other) {
    const { evaluation, trials } = one;
    const judge = await trustIn(db, evaluation, trials);
    return { kind: "report", report: reportFrom(evaluation, trials, judge) };
  }
  return more.length
    ? { kind: "ranking", ranking: rankingIn([one, other, ...more]) }
    : { kind: "comparison", comparison: comparisonIn(one, other) };
}

/** What a report on these evaluations says now. */
export const previewChats = (
  database: Database,
  { of, works }: { of: string[]; works: boolean },
): Promise<ChatPreview> =>
  database.read("evaluator", async (db) =>
    previewOf(db, of, {
      refs: (await hasTables(db)) ? await chatRefs(db) : [],
      read: (id) => evaluationIn(db, { id, works }),
      sharedWith: (ids) => sharedWith(db, ids),
      contentOf: (chosen) => contentIn(db, chosen),
    }),
  );
