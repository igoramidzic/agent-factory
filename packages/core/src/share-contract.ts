/** Read-only copies of a chat, for other signed-in people who have the link. */

import { z } from "zod";

/** Unguessable, since the link is what lets someone signed in open the chat. */
export const shareTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

const messageFields = { seq: z.number(), at: z.string() };
/**
 * What a shared chat shows, and all it shows. Tool calls, command output, changes, documents,
 * attached files, reviews and what sub-agents said are never part of it.
 */
export const sharedMessageSchema = z.discriminatedUnion("role", [
  z.object({
    ...messageFields,
    role: z.literal("requester"),
    text: z.string(),
    /** How many files came with it. They are not shared. */
    files: z.int().positive().optional(),
  }),
  z.object({ ...messageFields, role: z.literal("assistant"), text: z.string() }),
  /** The turn ended without a finished answer. Why is not shared. */
  z.object({ ...messageFields, role: z.literal("stopped") }),
]);
export type SharedMessage = z.infer<typeof sharedMessageSchema>;

export const sharedChatSchema = z.object({
  title: z.string(),
  sharedBy: z.string(),
  /** When it was shared, or last updated. */
  sharedAt: z.string(),
  /** The chat itself, only for the person whose chat it is. */
  chatId: z.uuid().optional(),
  messages: z.array(sharedMessageSchema),
});
export type SharedChat = z.infer<typeof sharedChatSchema>;

/** What the owner of a chat sees about sharing it. */
export const chatShareSchema = z.object({
  /** Null while it is not shared. `outdated`: the chat has more to share since. */
  share: z
    .object({ token: shareTokenSchema, sharedAt: z.string(), outdated: z.boolean() })
    .nullable(),
  /** What sharing it now would show, through its last finished turn. Null before there is one. */
  preview: z
    .object({ through: z.number(), title: z.string(), messages: z.array(sharedMessageSchema) })
    .nullable(),
});
export type ChatShare = z.infer<typeof chatShareSchema>;

/** Shares the chat, or updates what is shared, exactly as far as the preview the person saw. */
export const shareChatSchema = z.strictObject({ through: z.int().positive() });
export type ShareChatRequest = z.infer<typeof shareChatSchema>;
