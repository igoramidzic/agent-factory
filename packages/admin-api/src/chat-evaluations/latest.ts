/** Whether the chats as they are now have been evaluated, and what changed since the last time. */

import { TEST_CHATS } from "@af/chat-cases";
import type { ChatCode, Commit } from "@af/chat-cases/code";
import type { Database, Query } from "../database";
import { reportWith, type ReportRef } from "../evaluations/reports";
import type { LatestState } from "../evaluations/state";
import type { Share } from "../evaluations/statistics";
import { evaluationIn } from "./evaluations";
import { chatRefs, isLongChat, type ChatEvaluationRef } from "./refs";
import { hasTables } from "./trials";

export interface LatestChats {
  state: LatestState;
  /** The commit that is checked out. Null: there is no git here, as in a deployment. */
  revision: string | null;
  /** Files of the chats that are not committed. */
  uncommitted: string[];
  /** The evaluation that tried the chats as they are now, or is about to. */
  evaluation: ChatEvaluationRef | null;
  /** Test chats that were held with them, of all that there are. */
  covered: { short: Share; long: Share };
  report: ReportRef | null;
  /** The last one before, if the chats changed since then. */
  before: ChatEvaluationRef | null;
  /** What was committed since then and has a part in the chats. Null: nobody can say. */
  commits: Commit[] | null;
}

/** Tells the code of the app at one time from that at another. For tests, anything that can. */
export type CodeOfChats = Pick<ChatCode, "now" | "in" | "since">;

async function coveredBy(db: Query, evaluations: string[]): Promise<LatestChats["covered"]> {
  const all = TEST_CHATS.map(({ id }) => id);
  const { rows } = evaluations.length
    ? await db.query<{ test: string }>(
        `SELECT DISTINCT test FROM trials
         WHERE evaluation_id=ANY($1::uuid[]) AND status='done' AND test=ANY($2)`,
        [evaluations, all],
      )
    : { rows: [] };
  const held = new Set(rows.map(({ test }) => test));
  const shareOf = (tests: string[]) => ({
    count: tests.filter((id) => held.has(id)).length,
    of: tests.length,
  });
  return {
    short: shareOf(all.filter((id) => !isLongChat(id))),
    long: shareOf(all.filter(isLongChat)),
  };
}

/** The commit alone, without the mark for what was changed on top of it. */
const commitOf = ({ revision }: ChatEvaluationRef) => revision?.split("+")[0] ?? null;

export async function latestChats(
  database: Database,
  { code, works }: { code: CodeOfChats; works: boolean },
): Promise<LatestChats> {
  const now = await code.now();
  const refs = await database.read("evaluator", async (db) =>
    (await hasTables(db)) ? chatRefs(db) : [],
  );
  const mine: ChatEvaluationRef[] = [];
  for (const one of refs) {
    const commit = commitOf(one);
    // Older ones only say their commit. What came on top of it is not known, so that has to do.
    const ran = one.code ?? (now && commit ? await code.in(commit) : null);
    if (now && ran === now.code) mine.push(one);
  }
  return database.read("evaluator", async (db): Promise<LatestChats> => {
    const over = mine.filter(({ finished }) => finished);
    const ids = over.map(({ id }) => id);
    const report = await reportWith(db, ids);
    const answer = {
      revision: now?.revision ?? null,
      uncommitted: now?.changed ?? [],
      covered: await coveredBy(db, ids),
      report,
      before: null,
      commits: null,
    };
    if (!now) return { ...answer, state: "unknown", evaluation: null };
    if (over[0])
      return { ...answer, state: report ? "reported" : "evaluated", evaluation: over[0] };
    const begun = mine[0];
    const state = begun && (await evaluationIn(db, { id: begun.id, works })).evaluation.state;
    const before = refs.find(({ finished }) => finished) ?? null;
    const commit = before && commitOf(before);
    return {
      ...answer,
      state: state === "running" ? "running" : begun ? "stopped" : "changed",
      evaluation: begun ?? null,
      before,
      commits: commit ? await code.since(commit) : null,
    };
  });
}
