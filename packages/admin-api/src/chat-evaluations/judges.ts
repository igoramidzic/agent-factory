/** How often a judge is right about chats whose grade is known. */

import { PAIRS, versionOfPair } from "@af/chat-cases";
import { sum } from "../evaluations/score";
import type { ChatShare } from "./score";
import type { ChatTrial, ChatVerdict } from "./trials";

export interface JudgedTry {
  id: string;
  status: ChatTrial["status"];
  verdict: ChatVerdict | null;
}

/** Two chats that only differ in what the requirement is about. */
export interface JudgedPair {
  id: string;
  title: string;
  requirement: string;
  /** The requirement holds. */
  good: JudgedTry[];
  /** It does not. */
  bad: JudgedTry[];
}

export interface ChatJudgeResult {
  /** Chats in which the requirement holds, and the judge says so. */
  good: ChatShare;
  /** Those in which it does not. */
  bad: ChatShare;
  /** Pairs of which it got both right, each time. A judge that always says the same gets none. */
  pairs: ChatShare;
  /** It left the decision to a person. Neither right nor wrong. */
  unclear: number;
  rows: JudgedPair[];
}

const KNOWN = new Map(PAIRS.map((pair) => [pair.id, pair]));
/** Whether the pair still asks for the same. */
export const isCurrent = ({ test, version }: Pick<ChatTrial, "test" | "version">): boolean => {
  const pair = KNOWN.get(test.split("/")[0]!);
  return !!pair && version === versionOfPair(pair);
};

/** Null: nothing is graded. */
export function judgedOf(trials: ChatTrial[]): ChatJudgeResult | null {
  const rows = [...new Set(trials.map(({ test }) => test.split("/")[0]!))].map((id) => {
    const side = (name: "good" | "bad") =>
      trials
        .filter(({ test }) => test === `${id}/${name}`)
        .map(({ id, status, grades }) => ({ id, status, verdict: grades[0]?.verdict ?? null }));
    return {
      id,
      title: KNOWN.get(id)?.title ?? id,
      requirement: KNOWN.get(id)?.requirement.text ?? "",
      good: side("good"),
      bad: side("bad"),
    };
  });
  const given = (side: "good" | "bad") =>
    rows.flatMap((row) => row[side].flatMap(({ verdict }) => verdict ?? []));
  const [good, bad] = [given("good"), given("bad")];
  if (!good.length && !bad.length) return null;
  const right = (all: ChatVerdict[], verdict: ChatVerdict) => ({
    count: all.filter((one) => one === verdict).length,
    of: all.length,
  });
  const both = rows.filter((row) =>
    [row.good, row.bad].every((tries) => tries.length && tries.every(({ verdict }) => verdict)),
  );
  return {
    good: right(good, "met"),
    bad: right(bad, "missed"),
    pairs: {
      count: both.filter(
        (row) =>
          row.good.every(({ verdict }) => verdict === "met") &&
          row.bad.every(({ verdict }) => verdict === "missed"),
      ).length,
      of: both.length,
    },
    unclear: sum([good, bad].map((all) => all.filter((one) => one === "unclear").length)),
    rows,
  };
}
