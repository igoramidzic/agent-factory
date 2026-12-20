import { z } from "zod";

const id = z.number().int().positive();
const sha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
export const reviewKeySchema = z.strictObject({ project: id, iid: id });
export type ReviewKey = z.infer<typeof reviewKeySchema>;
export const reviewListQuery = z.strictObject({
  role: z.enum(["authored", "requested"]),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});
export const reviewLinkSchema = z.strictObject({ url: z.string().trim().max(1500) });
const row = reviewKeySchema.extend({
  slug: z.string(),
  title: z.string(),
  author: z.string(),
  draft: z.boolean(),
  updated: z.string(),
});
export const reviewListSchema = z.object({ items: z.array(row), next: id.nullable() });
export type ReviewList = z.infer<typeof reviewListSchema>;

export const reviewPinSchema = reviewKeySchema.extend({
  version: id,
  base: sha,
  start: sha,
  head: sha,
  source: z.string(),
  target: z.string(),
  state: z.string(),
});
export type ReviewPin = z.infer<typeof reviewPinSchema>;
export function sameReviewPin(a: ReviewPin | null, b: ReviewPin | null): boolean {
  return (
    !!a &&
    !!b &&
    Object.keys(reviewPinSchema.shape).every(
      (key) => a[key as keyof ReviewPin] === b[key as keyof ReviewPin],
    )
  );
}
export const reviewJobRefSchema = z.strictObject({ kind: z.literal("job"), pipeline: id, job: id });
export type ReviewJobRef = z.infer<typeof reviewJobRefSchema>;
export const reviewTraceQuery = z.strictObject({ pin: reviewPinSchema, ref: reviewJobRefSchema });
export const reviewTraceSchema = z.object({
  ref: reviewJobRefSchema,
  sha,
  lines: z
    .array(z.object({ number: id, text: z.string().max(256) }))
    .min(1)
    .max(12),
});
export type ReviewTrace = z.infer<typeof reviewTraceSchema>;
export const reviewJobSchema = z.object({
  id,
  stage: z.string(),
  name: z.string(),
  status: z.string(),
  duration: z.number().nonnegative().nullable(),
  url: z.url({ protocol: /^https?$/ }),
  erased: z.boolean(),
  optional: z.boolean(),
});
export type ReviewJob = z.infer<typeof reviewJobSchema>;
export const reviewCiSchema = z.object({
  kind: z.enum([
    "waiting",
    "branch",
    "merge-request",
    "merged-result",
    "outdated",
    "cross-project",
    "unsupported",
  ]),
  pipeline: id.optional(),
  sha: sha.optional(),
  url: z.url({ protocol: /^https?$/ }).optional(),
  status: z.string(),
  jobs: z.array(reviewJobSchema).nullable(),
  partial: z.boolean(),
  traces: z.boolean(),
});
export type ReviewCi = z.infer<typeof reviewCiSchema>;

export const reviewQuestionSchema = z.strictObject({
  job: reviewJobRefSchema.optional(),
  pin: reviewPinSchema,
  requestId: z.uuid(),
  question: z.string().trim().min(1).max(4000),
});
export type ReviewQuestion = z.infer<typeof reviewQuestionSchema>;
export const reviewReceiptSchema = z.object({ taskId: z.uuid(), turn: id });
const anchor = z.object({ path: z.string(), side: z.enum(["old", "new"]), line: id });
export type ReviewAnchor = z.infer<typeof anchor>;
const citation = z.union([anchor, z.object({ note: id }), z.object({ job: id, line: id })]);
export type ReviewCitation = z.infer<typeof citation>;
const answer = z.object({ text: z.string(), citations: z.array(citation), stale: z.boolean() });
export type ReviewAnswer = z.infer<typeof answer>;
export const reviewChatSchema = z.object({
  taskId: z.uuid(),
  published: z.boolean(),
  fixes: z.boolean().optional(),
  busy: z.boolean(),
  turns: z.array(
    z.object({
      turn: id,
      pin: reviewPinSchema,
      job: reviewJobRefSchema.optional(),
      question: z.string(),
      answer: answer.nullable(),
      pending: z.boolean(),
    }),
  ),
});
export type ReviewChat = z.infer<typeof reviewChatSchema>;

export const discussionQuery = z.strictObject({
  pin: reviewPinSchema,
  page: z.number().int().min(1).max(10000),
});
const threadVersion = z.string().regex(/^[a-f0-9]{64}$/);
const discussionId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const reviewDetailQuery = reviewKeySchema.extend({ thread: discussionId.optional() });
export type ReviewDetailQuery = z.infer<typeof reviewDetailQuery>;
const threadRef = z.strictObject({ id: discussionId, version: threadVersion });
export const discussionSelectionSchema = z
  .array(threadRef)
  .min(1)
  .max(8)
  .refine((threads) => new Set(threads.map((t) => t.id)).size === threads.length);
export type DiscussionSelection = z.infer<typeof discussionSelectionSchema>;

export const reviewFixReceiptSchema = z.object({ taskId: z.uuid() });
export const reviewFixSchema = z.strictObject({
  taskId: z.uuid(),
  requestId: z.uuid(),
  pin: reviewPinSchema,
  selection: z.discriminatedUnion("kind", [
    reviewJobRefSchema,
    z.strictObject({ kind: z.literal("discussions"), threads: discussionSelectionSchema }),
  ]),
});
export type ReviewFix = z.infer<typeof reviewFixSchema>;

const target = z.strictObject({
  requestId: z.uuid(),
  actor: id,
  pin: reviewPinSchema,
  thread: threadRef,
});
export const discussionActionSchema = z.discriminatedUnion("action", [
  target.extend({ action: z.literal("reply"), body: z.string().trim().min(1).max(4000) }),
  target.extend({ action: z.enum(["resolve", "reopen"]) }),
  reviewKeySchema.extend({ action: z.literal("check"), requestId: z.uuid() }),
]);
export type DiscussionAction = z.infer<typeof discussionActionSchema>;
export type DiscussionWrite = Exclude<DiscussionAction, { action: "check" }>;
export const discussionReceiptSchema = z.object({
  requestId: z.uuid(),
  thread: discussionId,
  action: z.enum(["reply", "resolve", "reopen"]),
  status: z.enum(["confirmed", "uncertain", "rejected"]),
});
export type DiscussionReceipt = z.infer<typeof discussionReceiptSchema>;

export const discussionPageSchema = z.object({
  next: id.nullable(),
  partial: z.boolean(),
  threads: z.array(
    z.object({
      id: z.string(),
      unresolved: z.boolean().nullable(),
      version: threadVersion.optional(),
      notes: z.array(
        z.object({
          id,
          author: z.string(),
          body: z.string(),
          created: z.string(),
          placement: z.enum(["current", "outdated", "unplaced"]),
          anchor: anchor.nullable(),
        }),
      ),
    }),
  ),
});
export type DiscussionPage = z.infer<typeof discussionPageSchema>;
export const reviewDetailSchema = row.extend({
  url: z.string(),
  created: z.string(),
  state: z.string(),
  source: z.string(),
  target: z.string(),
  reviewers: z.array(z.string()).nullable(),
  fork: z.boolean(),
  head: sha.nullable(),
  pin: reviewPinSchema.nullable(),
  pipeline: z.string(),
  ci: reviewCiSchema.optional(),
  conflicts: z.boolean().nullable(),
  mergeStatus: z.string(),
  approvals: z
    .object({
      approved: z.boolean().nullable(),
      remaining: z.number().nullable(),
      by: z.array(z.string()),
    })
    .nullable(),
  discussions: discussionPageSchema,
  discussionActions: z
    .object({
      actor: id,
      login: z.string(),
      canResolve: z.boolean(),
      pending: z.array(discussionReceiptSchema),
    })
    .optional(),
  chat: reviewChatSchema.nullable(),
});
export type ReviewDetail = z.infer<typeof reviewDetailSchema>;
export const reviewDiffSchema = z.object({
  partial: z.boolean(),
  files: z.array(
    z.object({
      oldPath: z.string(),
      newPath: z.string(),
      status: z.enum(["added", "removed", "renamed", "modified"]),
      omitted: z.enum(["binary", "collapsed", "too large", "unavailable", "protected"]).nullable(),
      lines: z.array(z.object({ old: id.nullable(), new: id.nullable(), text: z.string() })),
    }),
  ),
});
export type ReviewDiff = z.infer<typeof reviewDiffSchema>;
