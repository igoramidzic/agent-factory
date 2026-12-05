import { z } from "zod";
import { findingSchema, reviewRoundSchema } from "../review/protocol";

export const checkReportSchema = z.object({
  command: z.string(),
  exitCode: z.number().int(),
  passed: z.boolean(),
  failedOnBase: z.boolean(),
  timedOut: z.boolean(),
  outputTail: z.string(),
  durationMs: z.number(),
});

export const verifyPlanSchema = z.object({
  setup: z.array(z.string()),
  verify: z.array(z.string()),
  /** Where the commands came from. Always read from the base commit, never the change. */
  source: z.enum(["catalog", "repo-file", "detected", "none"]),
});
export type VerifyPlan = z.infer<typeof verifyPlanSchema>;

export const directiveSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("initial") }),
  z.object({ kind: z.literal("fix_checks") }),
  z.object({ kind: z.literal("revise") }),
  z.object({ kind: z.literal("user_directed"), instructions: z.string().nullable() }),
]);

/**
 * Everything the pipeline needs to resume a task on any worker, stored as JSON on
 * the task row. Together with the workspace checkpoint (base commit + patch) it
 * replaces any in-memory or in-sandbox state.
 */
export const pipelineStateSchema = z.object({
  version: z.literal(1),
  /**
   * Ids of answered input requests already applied. An answer is applied exactly
   * once, and nothing has to be written between asking a question and suspending.
   */
  consumedInputs: z.array(z.string()),
  baseBranch: z.string().nullable(),
  baseSha: z.string().nullable(),
  branch: z.string().nullable(),
  plan: verifyPlanSchema.nullable(),
  /** Check results on the untouched base commit. */
  baseline: z.array(checkReportSchema).nullable(),
  /** Check results on the current change. */
  checks: z.array(checkReportSchema),
  /** What the next author pass is for. */
  directive: directiveSchema,
  authorPasses: z.number().int(),
  /** Check-fixing passes since the last review round. */
  fixAttempts: z.number().int(),
  /** Review rounds completed. */
  round: z.number().int(),
  findings: z.array(findingSchema),
  rounds: z.array(reviewRoundSchema),
  author: z.object({ title: z.string(), summary: z.string(), testing: z.string() }).nullable(),
  escalation: z
    .object({
      reason: z.enum(["round_limit", "stalemate"]),
      round: z.number().int(),
      decisions: z.array(
        z.object({
          findingId: z.string(),
          decision: z.enum(["fix", "accept"]),
          note: z.string().optional(),
        }),
      ),
      instructions: z.string().nullable(),
    })
    .nullable(),
  /** The user has decided: one more author pass if needed, an advisory review, then publish. */
  afterEscalation: z.boolean(),
  advisoryReviewDone: z.boolean(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cachedInputTokens: z.number(),
  }),
});
export type PipelineState = z.infer<typeof pipelineStateSchema>;

export function initialState(): PipelineState {
  return {
    version: 1,
    consumedInputs: [],
    baseBranch: null,
    baseSha: null,
    branch: null,
    plan: null,
    baseline: null,
    checks: [],
    directive: { kind: "initial" },
    authorPasses: 0,
    fixAttempts: 0,
    round: 0,
    findings: [],
    rounds: [],
    author: null,
    escalation: null,
    afterEscalation: false,
    advisoryReviewDone: false,
    usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
  };
}

export function parseState(raw: unknown): PipelineState {
  if (raw === null || raw === undefined) return initialState();
  if (typeof raw === "object" && Object.keys(raw).length === 0) return initialState();
  return pipelineStateSchema.parse(raw);
}
