import { z } from "zod";
import { reviewFixSchema } from "../review-contract";
import { requestWorkSchema } from "../request-activity";
import { checklistSchema } from "../checklist-contract";
import { chatAttachmentSchema, chatIntentSchema, implementationPlanSchema } from "../chat";
import { environmentPlanSchema } from "./environment";
import {
  decisionSchema,
  findingSchema,
  questionSchema,
  reviewRoundSchema,
} from "../review/protocol";
import { COMMIT_TYPES } from "./conventional";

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
  /** A new turn: the requester came back with a follow-up message. */
  z.object({ kind: z.literal("follow_up"), instructions: z.string() }),
  /** The requester wrote while the turn was in progress, after the author's pass. */
  z.object({ kind: z.literal("steer") }),
  /** The author stopped before editing and needs the requester's answer. */
  z.object({ kind: z.literal("clarify") }),
]);

/** A comment thread on the pull request, as the author is shown it. */
export const inboxThreadSchema = z.object({
  /** T1, T2, ...: how the author refers to it. */
  label: z.string(),
  threadId: z.string(),
  /** Started by the factory: its first note is the factory's own. */
  ours: z.boolean(),
  path: z.string().nullable(),
  line: z.number().int().nullable(),
  notes: z.array(z.object({ author: z.string(), body: z.string(), ours: z.boolean() })),
});
export type InboxThread = z.infer<typeof inboxThreadSchema>;

const threadsSchema = z.object({
  /** Notes up to this id were read into a turn already. */
  lastNoteId: z.number().int(),
  /** The turn the inbox was read for; 0 before any. */
  inboxTurn: z.number().int(),
  /** Threads with comments that were new when this turn started. */
  inbox: z.array(inboxThreadSchema),
  /** The thread that holds this turn's request, and gets the turn's result as a reply. */
  request: z.object({ turn: z.number().int(), threadId: z.string() }).nullable(),
  /** Review findings already posted as threads. */
  findingsPosted: z.array(z.string()),
  /** The last turn whose questions were posted. */
  questionsTurn: z.number().int(),
});

export function emptyThreads(): z.infer<typeof threadsSchema> {
  return {
    lastNoteId: 0,
    inboxTurn: 0,
    inbox: [],
    request: null,
    findingsPosted: [],
    questionsTurn: 0,
  };
}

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
  pinnedConversation: z.boolean().optional(),
  reviewFix: z
    .object({
      turn: z.int().positive(),
      input: reviewFixSchema,
      url: z.string(),
      slug: z.string(),
      user: z.uuid(),
      subject: z.string(),
      instance: z.string(),
      evidenceDigest: z.string(),
    })
    .optional(),
  /**
   * The chat is there, but nothing was read from the code host yet. Its next turn begins with
   * that: the commit of every repository and, with `request`, whether there is still work.
   */
  opening: z
    .object({
      /** The repositories it reads beside its own. */
      sources: z.array(
        z.object({
          id: z.uuid(),
          tlaId: z.uuid(),
          tla: z.string(),
          repo: z.string(),
          slug: z.string(),
        }),
      ),
    })
    .optional(),
  /** The open request this chat was started for, and what was suggested about it. */
  request: requestWorkSchema.optional(),
  intent: chatIntentSchema.optional(),
  autoSelect: z.literal(true).optional(),
  implementationPlan: implementationPlanSchema.optional(),
  /** The latest checklist, and the turn it was made in. */
  checklist: checklistSchema.extend({ turn: z.int() }).optional(),
  approvedPlanId: z.uuid().optional(),
  /** How often this turn moved the chat's work to another of its repositories. */
  moves: z.object({ turn: z.int(), count: z.int() }).optional(),
  publicationRevision: z.uuid().optional(),
  createRequest: z.literal(true).optional(),
  attachment: chatAttachmentSchema.optional(),
  pinnedSlug: z.string().optional(),
  pinnedProvider: z.string().optional(),
  branch: z.string().nullable(),
  plan: verifyPlanSchema.nullable(),
  /** Where the commands run, decided once from the base commit. Absent on older tasks. */
  environment: environmentPlanSchema.nullable().default(null),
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
  author: z
    .object({
      title: z.string(),
      summary: z.string(),
      testing: z.string(),
      // Defaults keep state written before these existed readable.
      type: z.enum(COMMIT_TYPES).default("chore"),
      scope: z.string().nullable().default(null),
      decisions: z.array(decisionSchema).default([]),
      questions: z.array(questionSchema).default([]),
      threadReplies: z
        .array(z.object({ thread: z.string(), reply: z.string(), done: z.boolean() }))
        .default([]),
    })
    .nullable(),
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

  /**
   * Where this turn's wall-clock time went, in milliseconds. `sandbox` is creating
   * the machine and cloning; `agentTools` is commands the agents chose to run;
   * `model` is waiting for the model.
   */
  timing: z
    .object({
      sandbox: z.number(),
      setup: z.number(),
      baseline: z.number(),
      model: z.number(),
      agentTools: z.number(),
      verify: z.number(),
    })
    .default(() => emptyTiming()),

  // --- Conversation. Defaults keep state written before these existed readable. ---

  /** 1 for the original request; each follow-up message starts the next turn. */
  turn: z.number().int().default(1),
  /** Highest `user.message` event already turned into a turn. */
  lastMessageSeq: z.number().int().default(0),
  /** The requester's follow-up messages, oldest first. */
  followUps: z.array(z.object({ turn: z.number().int(), text: z.string() })).default([]),
  /**
   * Messages the requester sent while a turn was in progress, oldest first.
   * `seen` once the author has read one, in its prompt or mid-run.
   */
  steering: z
    .array(
      z.object({
        turn: z.number().int(),
        /** Event sequence for a message, input request ID for a clarification. */
        seq: z.union([z.number().int(), z.string()]),
        text: z.string(),
        seen: z.boolean(),
      }),
    )
    .default([]),
  /** What each finished turn produced, for the next turn's prompt and the PR. */
  history: z
    .array(
      z.object({
        turn: z.number().int(),
        title: z.string(),
        summary: z.string(),
        outcome: z.string(),
      }),
    )
    .default([]),
  /** `round` when the current turn began: the round limit counts from here. */
  turnStartRound: z.number().int().default(0),
  /** The turn whose work the stored checkpoint holds. */
  checkpointTurn: z.number().int().default(1),
  /**
   * The branch this conversation works on, once it is published, and its pull
   * request. `number` is null where the factory pushes branches and opens no pull
   * request; `url` is then where a person can open one, or empty.
   */
  pullRequest: z
    .object({
      number: z.number().int().nullable(),
      url: z.string(),
      branch: z.string(),
      baseBranch: z.string(),
      /** False for a pull request the factory was pointed at but did not open. */
      owned: z.boolean(),
    })
    .nullable()
    .default(null),
  /**
   * Set while a turn builds on an existing branch: the workspace then starts as
   * the base branch with that branch squashed in, instead of the bare base.
   */
  continuation: z
    .object({
      /** The branch head the turn builds on. */
      headSha: z.string(),
      /** True when the base had commits the branch lacked, so the commit merges it in. */
      mergedBase: z.boolean(),
      /** Files that conflicted when the base was merged in. */
      conflicts: z.array(z.string()),
      /** Hash of the workspace patch before the author touched anything. */
      seedHash: z.string(),
    })
    .nullable()
    .default(null),
  /** The ticket the requester named (AIC-1234), shared by the task and publication. */
  ticket: z.string().nullable().default(null),
  /** The service or the first author pass owns the title. Later passes keep it. */
  hasOpeningTitle: z.boolean().default(false),
  /** Comment threads on the pull request, where the provider has them. */
  threads: threadsSchema.default(() => emptyThreads()),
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
    environment: null,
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
    timing: emptyTiming(),
    turn: 1,
    lastMessageSeq: 0,
    followUps: [],
    steering: [],
    history: [],
    turnStartRound: 0,
    checkpointTurn: 1,
    pullRequest: null,
    continuation: null,
    ticket: null,
    hasOpeningTitle: false,
    threads: emptyThreads(),
  };
}

export function emptyTiming() {
  return { sandbox: 0, setup: 0, baseline: 0, model: 0, agentTools: 0, verify: 0 };
}

export function parseState(raw: unknown): PipelineState {
  if (raw === null || raw === undefined) return initialState();
  if (typeof raw === "object" && Object.keys(raw).length === 0) return initialState();
  return pipelineStateSchema.parse(raw);
}
