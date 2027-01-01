/** Trials without a database, for what is worked out from them. */

import type { TestedBug, Trial } from "../src/review-evaluations/trials";

const NO_TOKENS = { input: 0, cached: 0, output: 0 };
export const bug = (id: string, more: Partial<TestedBug> = {}): TestedBug => ({
  id,
  severity: "high",
  kind: "logic",
  reach: "change",
  title: id,
  ...more,
});

export interface Short extends Partial<Omit<Trial, "tested" | "verdicts">> {
  bugs?: TestedBug[];
  size?: number | null;
  lines?: number;
  wrong?: number;
  real?: number;
  unclear?: number;
}
/** A trial of a change with the bugs "a" and "b", that found both. */
export const trial = ({
  bugs = [bug("a"), bug("b")],
  size = null,
  lines = 100,
  wrong = 0,
  real = 0,
  unclear = 0,
  ...more
}: Short = {}): Trial => {
  const found = more.found ?? bugs.map(({ id }) => id);
  return {
    id: "t",
    evaluation: "e",
    caseId: "shop/one",
    repeat: 1,
    status: "done",
    reason: null,
    model: "anthropic:claude-one",
    effort: "low",
    tested: { version: "v1", lines: { added: lines - 10, removed: 10 }, size, bugs },
    reviewer: "r1",
    judge: "j1",
    judgeModel: "judge",
    finishedAt: new Date(),
    seconds: 10,
    tokens: { input: 1000, cached: 400, output: 100 },
    judgeTokens: NO_TOKENS,
    served: ["claude-one"],
    shown: 1,
    ...more,
    found,
    verdicts: { found: found.length, real, false: wrong, unclear },
  };
};
