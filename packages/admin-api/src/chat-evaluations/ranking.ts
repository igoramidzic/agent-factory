/**
 * Three or four evaluations of the chats beside each other. As with two, only the test chats count
 * that all of them have held and that asked for the same in all.
 */

import { ENOUGH, grouped, leadBetween, type Lead, type Share } from "../evaluations/statistics";
import {
  compareChats,
  countOf,
  sharedBy,
  shareOf,
  usually,
  type ChatComparison,
  type ChatDifference,
  type ChatSide,
} from "./comparison";
import { isLongTrial, longOnes, shortOnes } from "./results";
import {
  chatScoreOf,
  paceOf,
  partsOfChats,
  rightPart,
  type ChatPace,
  type ChatScore,
} from "./score";

/** One of them, on what all have held. */
export interface RankedChats {
  /** Of the long chats. Null: there is none that all have. */
  score: ChatScore | null;
  pace: ChatPace | null;
  /** Short chats that it did right most of the time. Null: there is none that all have. */
  short: Share | null;
  /** How far the best one is ahead of it in long chats done right. Null for the best itself. */
  behind: Lead | null;
}
/** A test chat that some of them did right most of the time, and others did not. */
export interface DividingChat {
  id: string;
  long: boolean;
  /** How often each did it right, in the order of the ranking. */
  tries: Share[];
}

export interface ChatRanking {
  /** What is not the same in all. Empty: they only differ by chance. */
  differs: ChatDifference[];
  /** Why the long chats do not say which one is best, as with two. */
  unknown: ChatComparison["unknown"];
  /** The test chats that all have held. */
  shared: { short: number; long: number };
  /** Of these, how many all did right, and none did. */
  same: { right: number; wrong: number };
  some: DividingChat[];
}

/** The gravest reason first: what has to be put right before the others matter. */
const REASONS: NonNullable<ChatComparison["unknown"]>[] = ["running", "graded", "gaps", "few"];
const DIFFERENCES: ChatDifference[] = ["model", "app", "person", "judge", "roles"];

/** Puts them in order, the best in long chats first. If nobody can say that, they keep theirs. */
export function rankChats<T extends ChatSide>(
  sides: T[],
): ChatRanking & { ranked: (RankedChats & { side: T })[] } {
  const pairs = sides.flatMap((next, index) =>
    sides.slice(index + 1).map((base) => compareChats({ next, base })),
  );
  const all = sharedBy(sides.map(({ trials }) => trials)).map((trials, index) => ({
    side: sides[index]!,
    trials,
    long: longOnes(trials),
  }));
  const shared = { short: countOf(shortOnes(all[0]!.trials)), long: countOf(all[0]!.long) };
  const said = new Set(pairs.map(({ unknown }) => unknown));
  const unknown =
    REASONS.find((reason) => said.has(reason)) ?? (shared.long < ENOUGH ? "few" : null);

  const scored = all.map((one) => ({ ...one, score: chatScoreOf(one.long) }));
  const ordered = unknown
    ? scored
    : scored.toSorted(
        (a, b) =>
          b.score!.right.value - a.score!.right.value ||
          b.score!.met.count / b.score!.met.of - a.score!.met.count / a.score!.met.of,
      );
  const byTest = ordered.map(({ trials }) => grouped(trials, ({ test }) => test));
  const tests = [...byTest[0]!].map(([id, tries]): DividingChat => ({
    id,
    long: isLongTrial(tries[0]!),
    tries: byTest.map((mine) => shareOf(mine.get(id)!)),
  }));
  const right = tests.filter(({ tries }) => tries.every(usually));
  const wrong = tests.filter(({ tries }) => !tries.some(usually));
  const best = partsOfChats(ordered[0]!.long, rightPart);
  return {
    differs: DIFFERENCES.filter((what) => pairs.some(({ differs }) => differs.includes(what))),
    unknown,
    shared,
    same: { right: right.length, wrong: wrong.length },
    some: tests.filter((one) => !right.includes(one) && !wrong.includes(one)),
    ranked: ordered.map(({ side, trials, long, score }, index) => {
      const short = [...grouped(shortOnes(trials), ({ test }) => test).values()].map(shareOf);
      return {
        side,
        score,
        pace: paceOf(long),
        short: short.length ? { count: short.filter(usually).length, of: short.length } : null,
        behind: unknown || !index ? null : leadBetween(best, partsOfChats(long, rightPart)),
      };
    }),
  };
}
