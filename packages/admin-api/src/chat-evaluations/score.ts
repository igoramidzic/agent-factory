/**
 * How well a model works with somebody, from what its long chats came to.
 *
 * A long chat is done right when all that has to hold in it does, whoever found that out. What the
 * judge could not tell counts for neither side until a person has decided. A test chat counts once,
 * however often it was held, and what differs from one to the other says how far a number could be off.
 */

import { QUALITIES, type Quality } from "@af/chat-cases";
import { grouped, partsBy, rangeOf, sum, type Part, type Score } from "../evaluations/score";
import { verdictOf, type ChatTrial, type ChatVerdict } from "./trials";

export interface ChatShare {
  count: number;
  of: number;
}

/** One thing that had to hold in a long chat. */
export interface ChatItem {
  text: string;
  quality: Quality;
  verdict: ChatVerdict;
  /** `test`: the test itself saw it. `judge`: a model said so, or a person after it. */
  by: "test" | "judge";
  /** What was seen in its place, if it does not hold. */
  because: string | null;
}

export interface QualityScore extends ChatShare {
  quality: Quality;
  name: string;
  /** So many more wait for a person. */
  unclear: number;
}

export interface ChatScore {
  /** Chats done right, of a hundred. */
  right: Score;
  /** Tries that were done right. */
  tries: ChatShare;
  /** Test chats that were done right each time, of those that were held more than once. */
  steady: ChatShare | null;
  /** All that had to hold, in all chats together. */
  met: ChatShare;
  qualities: QualityScore[];
  unclear: number;
}

export function itemsOf({ checks, grades }: Pick<ChatTrial, "checks" | "grades">): ChatItem[] {
  return [
    ...checks.map(({ text, problem, quality = "result" }): ChatItem => ({
      text,
      quality,
      verdict: problem === null ? "met" : "missed",
      by: "test",
      because: problem,
    })),
    ...grades.map((grade): ChatItem => ({
      text: grade.requirement,
      quality: grade.quality ?? "result",
      verdict: verdictOf(grade),
      by: "judge",
      because: verdictOf(grade) === "met" ? null : (grade.ruledBecause ?? grade.because),
    })),
  ];
}

/** Where a judge is tried, what counts is whether it said what people had said before. */
export const isRight = (trial: ChatTrial): boolean =>
  trial.grades.some(({ quality }) => quality === null)
    ? trial.result === "passed"
    : trial.result !== "error" && itemsOf(trial).every(({ verdict }) => verdict !== "missed");

const done = (trials: ChatTrial[]) => trials.filter(({ status }) => status === "done");
const byTest = (trials: ChatTrial[]) =>
  done(trials).map((trial) => ({ ...trial, caseId: trial.test }));

/** What each test chat adds to the share that is done right. */
export const rightParts = (trials: ChatTrial[]): Map<string, Part> =>
  partsBy(byTest(trials), (trial) => ({ won: isRight(trial) ? 1 : 0, all: 1 }));

/** The same for all that had to hold. A chat that broke off has nothing that could. */
export const metParts = (trials: ChatTrial[]): Map<string, Part> =>
  partsBy(byTest(trials), (trial) => {
    const items = itemsOf(trial).filter(({ verdict }) => verdict !== "unclear");
    return { won: items.filter(({ verdict }) => verdict === "met").length, all: items.length };
  });

/** Null: none of the long chats is over. */
export function chatScoreOf(trials: ChatTrial[]): ChatScore | null {
  const over = done(trials);
  if (!over.length) return null;
  const items = over.flatMap(itemsOf);
  const shareOf = (some: ChatItem[]) => ({
    count: some.filter(({ verdict }) => verdict === "met").length,
    of: some.filter(({ verdict }) => verdict !== "unclear").length,
    unclear: some.filter(({ verdict }) => verdict === "unclear").length,
  });
  const { unclear, ...met } = shareOf(items);
  const again = [...grouped(over, ({ test }) => test).values()].filter(({ length }) => length > 1);
  return {
    right: rangeOf([...rightParts(over).values()]),
    tries: { count: over.filter(isRight).length, of: over.length },
    steady: again.length
      ? { count: again.filter((tries) => tries.every(isRight)).length, of: again.length }
      : null,
    met,
    unclear,
    qualities: (Object.keys(QUALITIES) as Quality[]).flatMap((quality) => {
      const mine = items.filter((item) => item.quality === quality);
      return mine.length ? [{ quality, name: QUALITIES[quality], ...shareOf(mine) }] : [];
    }),
  };
}

/** What one test chat takes the person and the agent, on average. */
export interface ChatPace {
  messages: number;
  /** For one answer. */
  seconds: number;
  /** Of the agent, for one chat. */
  tokens: number;
}
export function paceOf(trials: ChatTrial[]): ChatPace | null {
  const over = done(trials).filter(({ messages }) => messages);
  if (!over.length) return null;
  const messages = sum(over.map((trial) => trial.messages));
  return {
    messages: messages / over.length,
    seconds: sum(over.map(({ seconds }) => seconds ?? 0)) / messages,
    tokens: sum(over.map(({ tokens: { agent } }) => agent.input + agent.output)) / over.length,
  };
}
