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
