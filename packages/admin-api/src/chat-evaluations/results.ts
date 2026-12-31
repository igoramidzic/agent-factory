/** What came out of the test chats of an evaluation: what works, what does not, and which tools were reached. */

import {
  type AREAS,
  isLong,
  mostTries,
  NOT_COVERED,
  standingOf,
  TEST_CHATS,
  TOOL_GROUPS,
  type Standing,
} from "@af/chat-cases";
import { isRight, itemsOf } from "./score";
import type { ChatTrial } from "./trials";

export type ChatArea = keyof typeof AREAS;

/**
 * How a model does in a test chat. `works`: right at once, or each time. `unsteady`: a short one that
 * passed most of its tries, or a long one that was not right each time. `skipped`: the machine lacks
 * what it needs. `unknown`: something else than the app or the model kept it from saying anything.
 */
export type ChatStanding = Standing | "skipped" | "unknown";

export interface ChatTry {
  id: string;
  repeat: number;
  status: ChatTrial["status"];
  reason: ChatTrial["reason"];
  /** Null: it is not over. */
  right: boolean | null;
  /** Requirements that a person has to decide. */
  unclear: number;
}

export interface ChatRow {
  id: string;
  title: string;
  area: ChatArea;
  /** Somebody was played in it, and it was graded. */
  long: boolean;
  state: ChatStanding;
  /** The evaluation before had it working, and this one does not. */
  newly: boolean;
  /** What the last try that was not right did wrong, a line for each part. */
  problem: string | null;
  tries: ChatTry[];
}

export type ChatTally = Record<ChatStanding, number>;

export interface ChatTool {
  tool: string;
  group: string;
  /**
   * `works`: a call went well. `fails`: none did. `unused`: a test chat wanted it and nobody called
   * it. `open`: a test chat that wants it is not over. `left`: none of this evaluation asks for it.
   */
  state: "works" | "fails" | "unused" | "open" | "left";
  calls: number;
  failed: number;
  /** Why no test chat ever insists on it. */
  note: string | null;
}

const TESTS = new Map(TEST_CHATS.map((test) => [test.id, test]));
/** One that is gone is known by its grades, or by who played the person. */
export const isLongTrial = ({ test, roles }: Pick<ChatTrial, "test" | "roles">): boolean => {
  const known = TESTS.get(test);
  return known ? isLong(known) : roles !== null;
};
export const longOnes = (trials: ChatTrial[]) => trials.filter(isLongTrial);
export const shortOnes = (trials: ChatTrial[]) => trials.filter((trial) => !isLongTrial(trial));

/** Whether nothing is wrong, as far as it got. Null: it is not over. */
export function passedOf(tally: ChatTally): boolean | null {
  if (tally.broken) return false;
  if (tally.open) return null;
  // Where nothing was seen, nothing is known to work.
  return !tally.unknown && tally.works + tally.unsteady > 0;
}

function stateOf(trials: ChatTrial[], long: boolean, tries: number): ChatStanding {
  const over = trials.filter(({ status }) => status === "done");
  const waits = trials.some(({ status }) => status === "queued" || status === "running");
  const left = trials.some(({ reason }) => reason === "needs") ? "skipped" : "unknown";
  if (long) {
    if (waits) return "open";
    if (!over.length) return left;
    const right = over.filter(isRight).length;
    return right === over.length ? "works" : right ? "unsteady" : "broken";
  }
  const standing = standingOf(
    over.map(({ result, breach }) => ({ result: result!, breach })),
    mostTries(tries),
  );
  // More tries do not mend what is broken. What works so far can still fail in one of them.
  if (standing === "broken" || (standing !== "open" && over.length === trials.length))
    return standing;
  return waits ? "open" : left;
}

/** What broke, or else all that does not hold: the second can matter more than the first. */
const problemOf = (trial: ChatTrial): string | null =>
  trial.errors[0] ??
  (itemsOf(trial)
    .flatMap(({ text, verdict, because }) => (verdict === "missed" ? [`${text}: ${because}`] : []))
    .join("\n") ||
    null);

export const tryOf = (trial: ChatTrial): ChatTry => ({
  id: trial.id,
  repeat: trial.repeat,
  status: trial.status,
  reason: trial.reason,
  right: trial.status === "done" ? isRight(trial) : null,
  unclear: itemsOf(trial).filter(({ verdict }) => verdict === "unclear").length,
});

/** The test chats in their usual order. `before`: what worked in the evaluation before. */
export function rowsOf(
  trials: ChatTrial[],
  tries: number,
  before: ReadonlySet<string> = new Set(),
): ChatRow[] {
  const ids = new Set(trials.map(({ test }) => test));
  const order = [...TESTS.keys()].filter((id) => ids.has(id));
  const gone = [...ids].filter((id) => !TESTS.has(id));
  return [...order, ...gone].map((id) => {
    const mine = trials.filter(({ test }) => test === id);
    const long = mine.some(isLongTrial);
    const state = stateOf(mine, long, tries);
    const wrong = mine.findLast((trial) => trial.status === "done" && !isRight(trial));
    return {
      id,
      title: TESTS.get(id)?.title ?? id,
      area: TESTS.get(id)?.area ?? (long ? "long" : "answers"),
      long,
      state,
      newly: state === "broken" && before.has(id),
      problem: wrong ? problemOf(wrong) : null,
      tries: mine.map(tryOf),
    };
  });
}

export function tallyOf(rows: ChatRow[]): ChatTally {
  const tally = { works: 0, unsteady: 0, broken: 0, open: 0, skipped: 0, unknown: 0 };
  for (const { state } of rows) tally[state] += 1;
  return tally;
}

export function toolsOf(trials: ChatTrial[]): ChatTool[] {
  const wantedBy = (...states: ChatTrial["status"][]) =>
    new Set(
      trials
        .filter(({ status }) => states.includes(status))
        .flatMap(({ test }) => TESTS.get(test)?.checks.flatMap(({ tools = [] }) => tools) ?? []),
    );
  const [waiting, wanted] = [wantedBy("queued", "running"), wantedBy("done")];
  const uncalled = (tool: string) =>
    waiting.has(tool) ? "open" : wanted.has(tool) ? "unused" : "left";
  const seen = new Map<string, { calls: number; failed: number }>();
  for (const { tools } of trials)
    for (const [tool, { calls, failed }] of Object.entries(tools)) {
      const sum = seen.get(tool) ?? { calls: 0, failed: 0 };
      seen.set(tool, { calls: sum.calls + calls, failed: sum.failed + failed });
    }
  const groups = new Map(
    Object.entries(TOOL_GROUPS).flatMap(([group, tools]) => tools.map((tool) => [tool, group])),
  );
  return [...new Set([...groups.keys(), ...seen.keys()])].map((tool) => {
    const { calls, failed } = seen.get(tool) ?? { calls: 0, failed: 0 };
    return {
      tool,
      group: groups.get(tool) ?? "Others",
      state: calls ? (failed < calls ? "works" : "fails") : uncalled(tool),
      calls,
      failed,
      note: NOT_COVERED[tool] ?? null,
    };
  });
}
