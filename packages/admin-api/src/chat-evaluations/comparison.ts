/**
 * Two evaluations of the chats head to head. Only the test chats count that both have held and that
 * asked for the same in both, and it says when chance alone could have made the difference.
 */

import {
  ENOUGH,
  grouped,
  inAll,
  isComplete,
  measured,
  type Measured,
  type Part,
  type Share,
} from "../evaluations/statistics";
import type { ChatEvaluation } from "./evaluations";
import { isLongTrial, longOnes, shortOnes } from "./results";
import { chatScoreOf, isRight, metPart, partsOfChats, rightPart, type ChatScore } from "./score";
import type { ChatTrial } from "./trials";

/**
 * What is not the same in the two. `app`: the code of the app, as far as its commit says. `roles`:
 * what the person and the judge are told.
 */
export type ChatDifference = "model" | "app" | "person" | "judge" | "roles";

/**
 * One number of both. `right`: long chats done right, of a hundred. `met`: requirements met, of a
 * hundred. `seconds`: how long one answer takes. `tokens`: what the agent uses in one long chat.
 */
export type ChatMeasure = "right" | "met" | "seconds" | "tokens";
export interface ChatMeasured extends Measured {
  measure: ChatMeasure;
}

export interface ChatRef {
  id: string;
  long: boolean;
  /** How often each did it right. */
  base: Share;
  next: Share;
}

export interface ChatComparison {
  /** Empty: they only differ by chance. */
  differs: ChatDifference[];
  /**
   * Why the long chats say nothing. `running`: not all are there. `graded`: another model played the
   * person or graded, or they were told something else. `few`: they share too few of them. `gaps`:
   * something kept too many from a result.
   */
  unknown: "running" | "graded" | "few" | "gaps" | null;
  /** The test chats that both have held, and that asked for the same. */
  shared: { short: number; long: number };
  /** On the long chats that both have. None if there are none. */
  measures: ChatMeasured[];
  /** The same for each of the two on those that both have. */
  scores: { base: ChatScore; next: ChatScore } | null;
  /** Test chats that only one of them did right most of the time. */
  only: { base: ChatRef[]; next: ChatRef[] };
  /** Of all shared ones, how many both did right, and neither did. */
  same: { right: number; wrong: number };
}

export type ChatSide = {
  evaluation: Pick<ChatEvaluation, "model" | "person" | "judge" | "revision" | "code" | "state">;
  trials: ChatTrial[];
};

/** What all of them have held, each with its own tries. */
export const sharedBy = (sides: ChatTrial[][]): ChatTrial[][] =>
  inAll(
    sides.map((trials) => trials.filter(({ status }) => status === "done")),
    ({ test, version }) => `${test} ${version}`,
  );

/** How many test chats these are, however often each was held. */
export const countOf = (trials: ChatTrial[]) => new Set(trials.map(({ test }) => test)).size;

const MEASURES: Record<ChatMeasure, { per: number; part: (trial: ChatTrial) => Part }> = {
  right: { per: 100, part: rightPart },
  met: { per: 100, part: metPart },
  seconds: { per: 1, part: ({ seconds, messages }) => ({ won: seconds ?? 0, all: messages }) },
  tokens: {
    per: 1,
    part: ({ tokens: { agent } }) => ({ won: agent.input + agent.output, all: 1 }),
  },
};

/** Older ones do not say which files they ran on, only the commit. */
const sameApp = (one: ChatSide["evaluation"], other: ChatSide["evaluation"]) =>
  one.code && other.code
    ? one.code === other.code
    : // Of two that had changes on top of their commit, nobody knows whether these were the same.
      one.revision === other.revision && !one.revision?.includes("+");

const rolesOf = (trials: ChatTrial[]) =>
  [...new Set(trials.flatMap(({ roles }) => roles ?? []))].sort().join();

/** Tries done right. */
export const shareOf = (trials: ChatTrial[]): Share => ({
  count: trials.filter(isRight).length,
  of: trials.length,
});
export const usually = ({ count, of }: Share) => 2 * count > of;

export function compareChats({ next, base }: { next: ChatSide; base: ChatSide }): ChatComparison {
  const [mine, theirs] = sharedBy([next.trials, base.trials]) as [ChatTrial[], ChatTrial[]];
  const [long, longBefore] = [longOnes(mine), longOnes(theirs)];
  const [now, was] = [next.evaluation, base.evaluation];
  const differs: ChatDifference[] = [];
  if (now.model !== was.model) differs.push("model");
  if (!sameApp(now, was)) differs.push("app");
  if (long.length) {
    if (now.person !== was.person) differs.push("person");
    if (now.judge !== was.judge) differs.push("judge");
    if (rolesOf(long) !== rolesOf(longBefore)) differs.push("roles");
  }

  const complete = isComplete([longOnes(next.trials), longOnes(base.trials)], ({ test }) => test);
  const shared = { short: countOf(shortOnes(mine)), long: countOf(long) };
  const unknown = [now, was].some(({ state }) => state !== "finished")
    ? "running"
    : differs.some((what) => what === "person" || what === "judge" || what === "roles")
      ? "graded"
      : shared.long < ENOUGH
        ? "few"
        : !complete
          ? "gaps"
          : null;

  const before = grouped(theirs, ({ test }) => test);
  const refs = [...grouped(mine, ({ test }) => test)].map(([id, tries]): ChatRef => ({
    id,
    long: isLongTrial(tries[0]!),
    base: shareOf(before.get(id)!),
    next: shareOf(tries),
  }));
  const pick = (then: boolean, today: boolean) =>
    refs.filter((ref) => usually(ref.base) === then && usually(ref.next) === today);
  return {
    differs,
    unknown,
    shared,
    measures: shared.long
      ? (Object.keys(MEASURES) as ChatMeasure[]).map((measure) => {
          const { per, part } = MEASURES[measure];
          const [next, base] = [partsOfChats(long, part), partsOfChats(longBefore, part)];
          return { measure, ...measured(per, { next, base }) };
        })
      : [],
    scores: shared.long ? { base: chatScoreOf(longBefore)!, next: chatScoreOf(long)! } : null,
    only: { base: pick(true, false), next: pick(false, true) },
    same: { right: pick(true, true).length, wrong: pick(false, false).length },
  };
}
