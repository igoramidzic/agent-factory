/** What a person thought of the agent's responses, and of a chat so far. */

import { z } from "zod";

export const feedbackLimits = { details: 2000 };

export const feedbackRatings = ["bad", "fine", "good"] as const;
export type FeedbackRating = (typeof feedbackRatings)[number];

/** What a rating is about, whichever way it went. Clients word them to match the rating. */
export const feedbackReasons = [
  "task",
  "instructions",
  "quality",
  "speed",
  "autonomy",
  "other",
] as const;
export type FeedbackReason = (typeof feedbackReasons)[number];

const feedbackSchema = z.object({
  /** The event that ended the response, as in the chat's history. Null: the chat so far. */
  seq: z.number().nullable(),
  rating: z.enum(feedbackRatings),
  reasons: z.array(z.enum(feedbackReasons)),
  details: z.string(),
});
export type Feedback = z.infer<typeof feedbackSchema>;

/** All the feedback on one chat. Only the person whose chat it is can read it here. */
export const chatFeedbackSchema = z.object({ feedback: z.array(feedbackSchema) });
export type ChatFeedback = z.infer<typeof chatFeedbackSchema>;

/** Finds what a person said about their chats before. */
export const searchFeedbackSchema = z.strictObject({
  text: z.string().trim().max(200).default(""),
  /** The first page is 1. */
  page: z.coerce.number().int().positive().default(1),
});
export type SearchFeedback = z.infer<typeof searchFeedbackSchema>;

export interface FoundFeedback {
  results: (Feedback & { taskId: string; at: string })[];
  /** How many of all results were rated good, from 0 to 100. */
  goodPercent: number;
  more: boolean;
}

/** Takes the place of what was said about the same thing before. Without a rating, that is removed. */
export const saveFeedbackSchema = z
  .strictObject({
    seq: z.int().positive().nullable(),
    rating: z.enum(feedbackRatings).nullable(),
    reasons: z
      .array(z.enum(feedbackReasons))
      .max(feedbackReasons.length)
      .default([])
      .transform((reasons) => [...new Set(reasons)]),
    details: z
      .string()
      .trim()
      .max(feedbackLimits.details, `Keep it under ${feedbackLimits.details} characters.`)
      // PostgreSQL cannot store it.
      .refine((text) => !text.includes("\0"), "Use plain text.")
      .default(""),
  })
  .refine(({ seq, rating }) => seq === null || rating !== "fine", "Rate a response good or bad.");
export type SaveFeedback = z.infer<typeof saveFeedbackSchema>;
export type SaveFeedbackInput = z.input<typeof saveFeedbackSchema>;
