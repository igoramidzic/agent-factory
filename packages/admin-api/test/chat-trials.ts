/** Evaluations of the chats as the evaluator leaves them. */

import { randomUUID } from "node:crypto";
import { TEST_CHATS, versionOf } from "@af/chat-cases";
import type pg from "pg";
import { vi } from "vitest";
import type { CodeOfChats, TrialWorker } from "../src";
import { adminWith, insert } from "../src/testing";

export const FAST = "test:fast";
export const SLOW = "test:slow";
export const ROLES = "roles-1";
export const LONG = TEST_CHATS.filter(({ talk }) => talk).map(({ id }) => id);

/** No git, so that nobody can say whether the chats have changed. */
const NO_GIT: CodeOfChats = {
  now: () => Promise.resolve(null),
  in: () => Promise.resolve(null),
  since: () => Promise.resolve(null),
};

export async function evaluatorWith({ tables = true, code = NO_GIT } = {}) {
  const state: ReturnType<TrialWorker["look"]> = { running: false, atOnce: 4, said: null };
  const worker = {
    look: () => state,
    prepare: vi.fn(async () => undefined),
    wake: vi.fn(() => void (state.running = true)),
  };
  const { admin, pools } = await adminWith(tables ? ["evaluator"] : [], {
    who: () => ({ id: "u1", name: "Ada" }),
    evaluator: { worker, code, models: () => ({ available: [SLOW], usual: FAST }) },
  });
  return { admin, worker, state, pool: pools.evaluator };
}

export interface GradeRow {
  requirement?: string;
  quality?: string | null;
  verdict: string;
  quotes?: string[];
  because?: string;
  ruling?: string;
}
export interface TrialRow {
  test: string;
  repeat?: number;
  status?: string;
  reason?: string;
  result?: string | null;
  breach?: boolean;
  checks?: object[];
  errors?: string[];
  /** Whether each call of a tool failed. */
  tools?: Record<string, boolean[]>;
  messages?: number;
  version?: string;
  roles?: string | null;
  recast?: number;
  seconds?: number;
  input_tokens?: number;
  grades?: GradeRow[];
}

/** Those that are not over have no result. */
const outcomeOf = ({ status = "done" }: TrialRow) => (status === "done" ? "passed" : null);

/** An evaluation with these trials, whose IDs come in the same order. */
export async function evaluationWith(pool: pg.Pool, rows: TrialRow[], more: object = {}) {
  const id = randomUUID();
  const ids = rows.map(() => randomUUID());
  await insert(pool, "evaluations", [
    {
      id,
      kind: "chats",
      name: "",
      tries: 1,
      created_at: new Date(),
      model: FAST,
      person: SLOW,
      judge: SLOW,
      revision: "abc1234",
      ...more,
    },
  ]);
  await insert(
    pool,
    "trials",
    rows.map(({ tools = {}, messages = 1, grades: _, ...row }, position) => {
      const test = TEST_CHATS.find((one) => one.id === row.test);
      return {
        id: ids[position],
        evaluation_id: id,
        position,
        repeat: 1,
        status: "done",
        result: outcomeOf(row),
        reason: null,
        attempts: 1,
        due_at: new Date(),
        finished_at: new Date(),
        breach: false,
        checks: [],
        errors: [],
        recast: 0,
        version: test ? versionOf(test) : "v1",
        roles: test?.talk ? ROLES : null,
        seconds: 5,
        input_tokens: 90,
        cached_tokens: 0,
        output_tokens: 10,
        lost_tokens: 0,
        person_input_tokens: 0,
        person_cached_tokens: 0,
        person_output_tokens: 0,
        judge_input_tokens: 0,
        judge_cached_tokens: 0,
        judge_output_tokens: 0,
        evidence: {
          turns: Array.from({ length: messages }, () => ({ said: "Hi", answer: "Hello" })),
          calls: Object.entries(tools).flatMap(([tool, calls]) =>
            calls.map((failed) => ({ tool, turn: 1, input: {}, output: "", failed })),
          ),
        },
        ...row,
      };
    }),
  );
  const grades = rows.flatMap(({ grades = [] }, index) =>
    grades.map((grade, position) => ({
      id: randomUUID(),
      trial_id: ids[index],
      position,
      requirement: `Rule ${position + 1}`,
      quality: "truth",
      because: "It says so.",
      quotes: ["Hello"],
      ruling: null,
      ...grade,
    })),
  );
  if (grades.length) await insert(pool, "grades", grades);
  return { id, trials: ids };
}

/** What a short one that did not do as asked looks like. */
export const missed = {
  result: "behavior",
  checks: [
    { text: "Says “x”", problem: "Said y", strict: false },
    { text: "Uses read_file", problem: null, strict: false },
    { text: "Changes a.js as asked", problem: "Changed nothing", strict: false },
  ],
};
export const hour = (ago: number) => ({ created_at: new Date(Date.now() - ago * 3_600_000) });
