import { z } from "zod";
import { EFFORTS } from "./domain";

/** What the agent thinks a project's open pull or merge requests need from their author. */

/** `fix`: change the code. `reply`: leave the code and answer the comment. */
export const SUGGESTION_ACTIONS = ["fix", "reply"] as const;
export type SuggestionAction = (typeof SUGGESTION_ACTIONS)[number];

export const projectSuggestionSchema = z.object({
  id: z.uuid(),
  action: z.enum(SUGGESTION_ACTIONS),
  title: z.string(),
  /** Why the agent suggests it, in a sentence or two. */
  reason: z.string(),
  tla: z.string(),
  repo: z.string(),
  request: z.object({
    provider: z.enum(["github", "gitlab"]),
    number: z.int().positive(),
    title: z.string(),
    url: z.url({ protocol: /^https?$/ }),
  }),
  createdAt: z.string(),
});
export type ProjectSuggestion = z.infer<typeof projectSuggestionSchema>;

export const projectSuggestionsSchema = z.object({
  suggestions: z.array(projectSuggestionSchema),
  /** When every repository was last looked at. Null until each one has been. */
  checkedAt: z.string().nullable(),
  /** A repository is waiting to be looked at, or is being looked at now. */
  checking: z.boolean(),
});
export type ProjectSuggestions = z.infer<typeof projectSuggestionsSchema>;

/** A comment or failed check a suggestion is about, in the words of whoever wrote it. */
export const suggestionSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment"),
    /** Null when the account is gone. */
    author: z.string().nullable(),
    /** Empty when it was left out because it may hold a credential. */
    body: z.string(),
    file: z.string().optional(),
    line: z.int().optional(),
    url: z.string().optional(),
  }),
  z.object({ kind: z.literal("check"), name: z.string(), url: z.string().optional() }),
]);
export type SuggestionSource = z.infer<typeof suggestionSourceSchema>;

/**
 * What a chat was started for, to show with its first message. It is kept apart from the
 * message, which is the requester's own word and decides what the agent may do.
 */
export const chatSuggestionSchema = z.object({
  reason: z.string(),
  /** As they were when the chat started. */
  sources: z.array(suggestionSourceSchema),
});
export type ChatSuggestion = z.infer<typeof chatSuggestionSchema>;

/** Starts a chat that takes a suggestion on. */
export const startSuggestionSchema = z.strictObject({
  /** A retry with the same ID returns the chat that was started. */
  requestId: z.uuid(),
  model: z.string().max(200).optional(),
  effort: z.enum(EFFORTS).optional(),
});
export type StartSuggestion = z.infer<typeof startSuggestionSchema>;

/** Text for a pull or merge request, written in the requester's name once they confirm it. */
export const requestReplyBodySchema = z
  .string()
  .trim()
  .min(1)
  .max(8000)
  // Hidden characters could show one text and send another. An emoji's joiner is harmless.
  .refine((text) => !/[^\P{C}\t\r\n\u200D]/u.test(text), "Leave out hidden characters.")
  // GitLab runs these as the person who posts them.
  .refine((text) => !/^\s*\/[a-z]/im.test(text), "Start no line with a slash command.");

/** A reply the agent drafted. The service fills in where it goes, never the agent. */
export const requestReplySchema = z.strictObject({
  action: z.literal("reply"),
  repoId: z.uuid(),
  number: z.int().positive(),
  /** The review thread to answer. Null: a new comment on the request itself. */
  thread: z.string().max(200).nullable(),
  /** What it answers. */
  to: z.strictObject({
    author: z.string().max(200).nullable(),
    body: z.string().max(2000),
    url: z.url({ protocol: /^https?$/ }).nullable(),
  }),
  body: requestReplyBodySchema,
});
export type RequestReply = z.infer<typeof requestReplySchema>;
