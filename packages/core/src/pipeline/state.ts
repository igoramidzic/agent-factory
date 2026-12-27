import { z } from "zod";
import { reviewFixSchema } from "../review-contract";
import { requestWorkSchema } from "../request-activity";
import { chatAttachmentSchema, chatIntentSchema } from "../chat";
import { checklistSchema } from "../checklist-contract";

/** Everything a chat needs to continue on any instance, stored as JSON on its row. */
const fields = z.object({
  version: z.literal(1),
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
          /** Absent for the default branch. */
          baseBranch: z.string().optional(),
        }),
      ),
    })
    .optional(),
  /** The open request this chat was started for, and what was suggested about it. */
  request: requestWorkSchema.optional(),
  /** A chat from December 2026 can still say "plan", which read and changed nothing. */
  intent: chatIntentSchema.optional().catch("ask"),
  autoSelect: z.literal(true).optional(),
  /** Plan mode: the agent looks into what is asked and proposes a plan, and changes nothing. */
  planning: z.boolean().optional(),
  /** The latest plan: the event that holds it and the turn it ended. Older builds own `plan`. */
  proposedPlan: z
    .object({
      seq: z.int().positive(),
      turn: z.int(),
      /** The turn that its requester approved it for. */
      approved: z.int().optional(),
    })
    .optional(),
  /** The latest checklist and the turn it was made in. It only shows work, so it never stops any. */
  checklist: checklistSchema.extend({ turn: z.int() }).optional().catch(undefined),
  /** How often this turn moved the chat's work to another of its repositories. */
  moves: z.object({ turn: z.int(), count: z.int() }).optional(),
  publicationRevision: z.uuid().optional(),
  createRequest: z.literal(true).optional(),
  /** Older clients could quote source instead. A chat that still waits with that runs without. */
  attachment: chatAttachmentSchema.optional().catch(undefined),
  pinnedSlug: z.string().optional(),
  pinnedProvider: z.string().optional(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cachedInputTokens: z.number(),
  }),
  /** 1 for the original request; each follow-up message starts the next turn. */
  turn: z.int().default(1),
  /** Highest `user.message` event already turned into a turn. */
  lastMessageSeq: z.int().default(0),
  /** Where a task from before chats pushed its work. A chat has publications instead. */
  branch: z.string().nullable().default(null),
  pullRequest: z.object({ branch: z.string() }).nullable().default(null),
});
export type PipelineState = z.infer<typeof fields>;

/** Loose: rewriting a state keeps what an older or a newer build stored beside these fields. */
export const pipelineStateSchema = fields.loose();

/**
 * Builds from before 2026-12-26 refuse a state without these, and one can still serve chats
 * from the same database while a deployment rolls over. Nothing here reads them.
 */
const FOR_OLDER_BUILDS = {
  consumedInputs: [],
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
};

/**
 * Whether the turn a chat is in only plans. A review fix and a publication are asked for with a
 * button of their own, so plan mode does not hold those back.
 */
export const plansOnly = ({ planning, publicationRevision, reviewFix, turn }: PipelineState) =>
  !!planning && !publicationRevision && reviewFix?.turn !== turn;

/** Whether a chat that has stopped waits for its requester to decide on the plan it ended with. */
export const awaitsApproval = ({ planning, proposedPlan, turn }: PipelineState) =>
  !!planning && proposedPlan?.turn === turn && !proposedPlan.approved;

export function initialState(): PipelineState {
  return {
    ...structuredClone(FOR_OLDER_BUILDS),
    version: 1,
    baseBranch: null,
    baseSha: null,
    usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
    turn: 1,
    lastMessageSeq: 0,
    branch: null,
    pullRequest: null,
  };
}

export function parseState(raw: unknown): PipelineState {
  if (raw === null || raw === undefined) return initialState();
  if (typeof raw === "object" && Object.keys(raw).length === 0) return initialState();
  return pipelineStateSchema.parse(raw);
}
