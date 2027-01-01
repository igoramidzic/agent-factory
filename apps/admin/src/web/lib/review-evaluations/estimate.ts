/** Which pull requests make a quick evaluation, and what a new one will take. */

import type { Contender, Setup, Tokens, Usual } from "@af/admin-api";
import type { Json } from "../api";
import { grouped } from "../utils";
import { contenderKey } from "./names";
import { allOf } from "./results";

type Test = Json<Setup>["cases"][number];
/** Of each kind so many. They take about a tenth of the tokens that all of them do. */
const QUICK: Record<Test["group"], number> = {
  standard: 10,
  large: 2,
  infrastructure: 4,
  repository: 2,
};
/** One in four has no bug, as among all of them. */
const CLEAN = 0.25;

/** Pull requests for a first impression. They are the same ones each time, so that it can be compared. */
export function quickOf(cases: Test[]): Test[] {
  /** They are taken from all over the list, which goes by codebase. */
  const some = (tests: Test[], most: number) => {
    const wanted = Math.min(most, tests.length);
    return Array.from(
      { length: wanted },
      (_, index) => tests[Math.floor(((index + 0.5) * tests.length) / wanted)]!,
    );
  };
  const chosen = Object.entries(QUICK).flatMap(([name, most]) => {
    const mine = cases.filter(({ group, size }) => group === name && size === null);
    const clean = some(
      mine.filter(({ bugs }) => !bugs),
      Math.round(most * CLEAN),
    );
    return [
      ...some(
        mine.filter(({ bugs }) => bugs),
        most - clean.length,
      ),
      ...clean,
    ];
  });
  return cases.filter((test) => chosen.includes(test));
}

export interface Estimate {
  /** Of the model, and of the judge that grades it. */
  tokens: Tokens;
  judgeTokens: Tokens;
  milliseconds: number;
  /** Trials about which nothing is known, because nobody has tried their pull request. */
  unknown: number;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** So many times their mean. */
function scaled(all: Tokens[], times: number): Tokens {
  const part = (name: keyof Tokens) =>
    all.length ? mean(all.map((tokens) => tokens[name])) * times : 0;
  return { input: part("input"), cached: part("cached"), output: part("output") };
}

/**
 * What an evaluation will take, from what earlier trials took. Where a model was not tried on a pull
 * request, others were: it takes as much as they did, times what it takes more than they do elsewhere.
 */
export function estimate(
  usual: Json<Usual>[],
  {
    contender,
    cases,
    repeats,
    atOnce,
  }: { contender: Contender; cases: string[]; repeats: number; atOnce: number },
): Estimate {
  const judging = !contender.effort;
  const known = grouped(
    usual.filter(({ effort }) => !effort === judging),
    ({ caseId }) => caseId,
  );
  const mine = (rows: Json<Usual>[] = []) =>
    rows.find((row) => contenderKey(row) === contenderKey(contender));
  /** How much more it takes than all of them do, where it was tried. */
  const more = (part: (row: Json<Usual>) => number) => {
    const factors = [...known.values()].flatMap((rows) => {
      const own = mine(rows);
      const all = mean(rows.map(part));
      return own && all ? [part(own) / all] : [];
    });
    return factors.length ? mean(factors) : 1;
  };
  const read = more(({ tokens }) => allOf(tokens));
  const graded = more(({ judgeTokens }) => allOf(judgeTokens));
  const took = more(({ seconds }) => seconds);
  const trials = cases.map((id) => {
    const rows = known.get(id);
    return (
      mine(rows) ??
      (rows && {
        tokens: scaled(
          rows.map(({ tokens }) => tokens),
          read,
        ),
        judgeTokens: scaled(
          rows.map(({ judgeTokens }) => judgeTokens),
          graded,
        ),
        seconds: mean(rows.map(({ seconds }) => seconds)) * took,
      })
    );
  });
  const sure = trials.filter((trial) => trial !== undefined);
  const seconds = repeats * sure.reduce((sum, trial) => sum + trial.seconds, 0);
  const longest = Math.max(0, ...sure.map(({ seconds }) => seconds));
  return {
    tokens: scaled(
      sure.map(({ tokens }) => tokens),
      repeats * sure.length,
    ),
    judgeTokens: scaled(
      sure.map(({ judgeTokens }) => judgeTokens),
      repeats * sure.length,
    ),
    milliseconds: 1000 * Math.max(longest, seconds / Math.max(1, atOnce)),
    unknown: repeats * (trials.length - sure.length),
  };
}
