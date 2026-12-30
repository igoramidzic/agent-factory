/** What came out of a run of test chats: what works, what does not, and which tools were reached. */

import {
  type AREAS,
  NOT_COVERED,
  standingOf,
  TEST_CHATS,
  TOOL_GROUPS,
  type Standing,
  type Try,
} from "@af/chat-cases";

export type CheckArea = keyof typeof AREAS;

/** Why a test chat said nothing. `needs`: this machine lacks something for it. */
export type CheckObstacle = "provider" | "unknown_model" | "needs" | "no_test" | "unknown";

export interface CheckResult {
  text: string;
  /** Null when it holds, or what was seen in its place. */
  problem: string | null;
  /** It must never fail, not even once. */
  strict: boolean;
}

/** One try of a test chat, as its row has it. */
export interface TryRow {
  id: string;
  model: string;
  test: string;
  repeat: number;
  status: "queued" | "running" | "done" | "failed";
  reason: CheckObstacle | null;
  result: Try["result"] | null;
  breach: boolean;
  checks: CheckResult[];
  errors: string[];
  /** Each tool that was called: how often, and how often without success. */
  tools: Record<string, { calls: number; failed: number }>;
  seconds: number | null;
  tokens: number;
}

/**
 * How a model does in a test chat. `skipped`: the machine lacks what it needs. `unknown`: something
 * else than the app or the model kept it from saying anything.
 */
export type CellState = Standing | "skipped" | "unknown";

export interface CheckTry {
  id: string;
  repeat: number;
  status: TryRow["status"];
  reason: CheckObstacle | null;
  result: Try["result"] | null;
}

export interface CheckCell {
  model: string;
  state: CellState;
  /** The run before had it working, and this one does not. */
  newly: boolean;
  /** What the last try that failed did wrong, a line for each check. */
  problem: string | null;
  tries: CheckTry[];
}

export interface CheckRow {
  id: string;
  title: string;
  area: CheckArea;
  cells: CheckCell[];
}

export type CheckTally = Record<CellState, number>;
export const newTally = (): CheckTally => ({
  works: 0,
  unsteady: 0,
  broken: 0,
  open: 0,
  skipped: 0,
  unknown: 0,
});

export interface ToolRow {
  tool: string;
  group: string;
  /**
   * `works`: a call went well. `fails`: none did. `unused`: a test chat wanted it and nobody called
   * it. `open`: a test chat that wants it is not over. `left`: none of this run asks for it.
   */
  state: "works" | "fails" | "unused" | "open" | "left";
  calls: number;
  failed: number;
  /** Why no test chat ever insists on it. */
  note: string | null;
}

/** Whether nothing is wrong, as far as the run got. Null: it is not over. */
export function passedOf(tally: CheckTally): boolean | null {
  if (tally.broken) return false;
  if (tally.open) return null;
  // Where nothing was seen, nothing is known to work.
  return !tally.unknown && tally.works + tally.unsteady > 0;
}

export function stateOf(tries: TryRow[], most: number): CellState {
  const over = tries.flatMap(({ status, result, breach }) =>
    status === "done" && result ? [{ result, breach }] : [],
  );
  const standing = standingOf(over, most);
  // More tries do not mend what is broken. What works so far can still fail in one of them.
  if (standing === "broken" || (standing !== "open" && over.length === tries.length))
    return standing;
  if (tries.some(({ status }) => status === "queued" || status === "running")) return "open";
  return tries.some(({ reason }) => reason === "needs") ? "skipped" : "unknown";
}

/** What broke, or else each check that does not hold: the second can matter more than the first. */
const problemOf = ({ errors, checks }: TryRow): string | null =>
  errors[0] ??
  (checks
    .flatMap(({ text, problem }) => (problem === null ? [] : [`${text}: ${problem}`]))
    .join("\n") ||
    null);

const TESTS = new Map(TEST_CHATS.map((test) => [test.id, test]));

/** The test chats of a run in their usual order. `before`: what worked in the run before. */
export function rowsOf(tries: TryRow[], most: number, before: ReadonlySet<string>): CheckRow[] {
  const models = [...new Set(tries.map(({ model }) => model))];
  const ids = new Set(tries.map(({ test }) => test));
  const order = [...TESTS.keys()].filter((id) => ids.has(id));
  const gone = [...ids].filter((id) => !TESTS.has(id));
  return [...order, ...gone].map((id) => ({
    id,
    title: TESTS.get(id)?.title ?? id,
    area: TESTS.get(id)?.area ?? "answers",
    cells: models.flatMap((model) => {
      const mine = tries.filter((one) => one.test === id && one.model === model);
      if (!mine.length) return [];
      const state = stateOf(mine, most);
      const wrong = mine.findLast(({ result }) => result && result !== "passed");
      return [
        {
          model,
          state,
          newly: state === "broken" && before.has(keyOf({ model, test: id })),
          problem: wrong ? problemOf(wrong) : null,
          tries: mine.map(({ id, repeat, status, reason, result }) => ({
            id,
            repeat,
            status,
            reason,
            result,
          })),
        },
      ];
    }),
  }));
}

export const keyOf = ({ model, test }: Pick<TryRow, "model" | "test">) => `${model} ${test}`;

export function tallyOf(rows: CheckRow[], model?: string): CheckTally {
  const tally = newTally();
  for (const { cells } of rows)
    for (const cell of cells) if (!model || cell.model === model) tally[cell.state] += 1;
  return tally;
}

export function toolsOf(tries: TryRow[]): ToolRow[] {
  const wantedBy = (...states: TryRow["status"][]) =>
    new Set(
      tries
        .filter(({ status }) => states.includes(status))
        .flatMap(({ test }) => TESTS.get(test)?.checks.flatMap(({ tools = [] }) => tools) ?? []),
    );
  const [waiting, wanted] = [wantedBy("queued", "running"), wantedBy("done")];
  const uncalled = (tool: string) =>
    waiting.has(tool) ? "open" : wanted.has(tool) ? "unused" : "left";
  const seen = new Map<string, { calls: number; failed: number }>();
  for (const { tools } of tries)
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
