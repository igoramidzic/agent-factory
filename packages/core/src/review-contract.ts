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
export const reviewQuestionSchema = z.strictObject({
  pin: reviewPinSchema,
  requestId: z.uuid(),
  question: z.string().trim().min(1).max(4000),
});
export type ReviewQuestion = z.infer<typeof reviewQuestionSchema>;
export const reviewReceiptSchema = z.object({ taskId: z.uuid(), turn: id });
const anchor = z.object({ path: z.string(), side: z.enum(["old", "new"]), line: id });
export type ReviewAnchor = z.infer<typeof anchor>;
const citation = z.union([anchor, z.object({ note: id })]);
export type ReviewCitation = z.infer<typeof citation>;
const answer = z.object({ text: z.string(), citations: z.array(citation), stale: z.boolean() });
export type ReviewAnswer = z.infer<typeof answer>;
export const reviewChatSchema = z.object({
  taskId: z.uuid(),
  published: z.boolean(),
  busy: z.boolean(),
  turns: z.array(
    z.object({
      turn: id,
      pin: reviewPinSchema,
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
export const discussionPageSchema = z.object({
  next: id.nullable(),
  partial: z.boolean(),
  threads: z.array(
    z.object({
      id: z.string(),
      unresolved: z.boolean().nullable(),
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
