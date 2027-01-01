/** Rows of evaluations, as auto review leaves them. */

import { randomUUID } from "node:crypto";
import { reviewCases, type ReviewCase } from "@af/review-cases";
import type pg from "pg";
import { insert } from "../src/testing";

const usual = reviewCases().filter(({ size, group }) => size === null && group === "standard");
/** Two with bugs and with findings whose grade is known, one without a bug, and two for the size. */
export const [FIRST, SECOND] = usual.filter(
  ({ bugs, labelled }) => bugs.length > 1 && labelled.some(({ bug }) => !bug),
) as [ReviewCase, ReviewCase];
export const CLEAN = usual.find(({ bugs }) => !bugs.length)!;
export const [SMALL, BIG] = reviewCases().filter(({ size }) => size !== null) as [
  ReviewCase,
  ReviewCase,
];

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();

export interface FindingRow {
  title?: string;
  verdict?: "found" | "real" | "false" | "unclear" | null;
  bugs?: string[];
  known?: { bug: string | null; because: string | null };
  ruling?: "found" | "real" | "false";
  ruled_bugs?: string[];
}
export interface TrialRow {
  model?: string;
  effort?: string | null;
  test?: ReviewCase;
  repeat?: number;
  status?: "queued" | "running" | "done" | "failed";
  reason?: string;
  /** How many of its bugs were found, the first ones first. */
  found?: number;
  /** Findings besides those. */
  others?: FindingRow[];
  version?: string;
  reviewer_version?: string;
  judge_version?: string | null;
  /** Minutes from now. */
  finished?: number;
  lease?: number;
  tokens?: [input: number, cached: number, output: number];
  seconds?: number;
  served?: string[];
}

/** Adds an evaluation with these trials, which is about the model of the first one. */
export async function evaluationWith(
  pool: pg.Pool,
  trials: TrialRow[],
  more: Record<string, unknown> & { created?: number } = {},
) {
  const { created = -60, ...columns } = more;
  const { model = "small", effort = "low" } = trials[0] ?? {};
  const id = randomUUID();
  await insert(pool, "evaluations", [
    {
      id,
      name: "Which one?",
      kind: "reviews",
      model,
      effort,
      judge: "judge",
      started_by: "Ada",
      created_at: at(created),
      token_limit: null,
      stopped_at: null,
      stopped_because: null,
      ...columns,
    },
  ]);
  const findings: object[] = [];
  const rows = trials.map(
    (
      {
        model = "small",
        effort = "low",
        test = FIRST,
        repeat = 1,
        status = "done",
        reason = null,
        found = 0,
        others = [],
        version = test.version,
        finished = -30,
        reviewer_version = "r1",
        judge_version = "j1",
        lease = 1,
        seconds = 20,
        tokens = [1000, 400, 100],
        served = [model],
      }: Omit<TrialRow, "reason"> & { reason?: string | null },
      position,
    ) => {
      const trial = randomUUID();
      const { lines, size } = test;
      const bugs = test.bugs.map(({ id, severity, kind, reach, title }) => ({
        id,
        severity,
        kind,
        reach,
        title,
      }));
      const reported = bugs.slice(0, found).map(({ id, title }): FindingRow => ({
        title,
        verdict: "found",
        bugs: [id],
      }));
      for (const [index, finding] of [...reported, ...others].entries())
        findings.push({
          id: randomUUID(),
          trial_id: trial,
          position: index,
          severity: "high",
          title: "Something",
          problem: "It goes wrong.",
          fix: null,
          path: "src/a.ts",
          line: 3,
          verdict: "false",
          bugs: [],
          because: "The judge says so.",
          known: null,
          ruling: null,
          ruled_bugs: [],
          ruled_because: null,
          ruled_by: null,
          ruled_at: finding.ruling ? at(-1) : null,
          ...finding,
        });
      const over = status === "done";
      return {
        id: trial,
        evaluation_id: id,
        position,
        model,
        effort,
        case_id: test.id,
        repeat,
        status,
        reason,
        attempts: status === "queued" ? 0 : 1,
        due_at: at(-60),
        claim: status === "running" ? randomUUID() : null,
        lease_until: status === "running" ? at(lease) : null,
        finished_at: over || status === "failed" ? at(finished) : null,
        tested: over ? { version, lines, size, bugs } : null,
        review: over
          ? {
              overview: "It adds something.",
              refuted: 1,
              omitted: [],
              shown: 1,
              read: ["a.ts"],
              served,
            }
          : null,
        ...(over && { reviewer_version, judge_version, seconds }),
        input_tokens: over ? tokens[0] : 0,
        cached_tokens: over ? tokens[1] : 0,
        output_tokens: over ? tokens[2] : 0,
        judge_input_tokens: over ? 50 : 0,
        judge_cached_tokens: over ? 20 : 0,
        judge_output_tokens: over ? 5 : 0,
        lost_tokens: 0,
        started_at: null,
      };
    },
  );
  // Rows take their columns from the first one.
  const columnsOf = Object.fromEntries(
    rows.flatMap((row) => Object.keys(row)).map((name) => [name, null]),
  );
  if (rows.length)
    await insert(
      pool,
      "trials",
      rows.map((row) => ({ ...columnsOf, ...row })),
    );
  if (findings.length) await insert(pool, "trial_findings", findings);
  return {
    id,
    trials: rows.map((row) => row.id),
    findings: findings.map((row) => (row as { id: string }).id),
  };
}

/** What the service said about itself, so many minutes ago. */
export const settingsRow = (pool: pg.Pool, evaluations = 2, minutes = 0) =>
  insert(pool, "settings", [
    { one: true, model: "test:small", effort: "low", evaluations, seen_at: at(-minutes) },
  ]);
