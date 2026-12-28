/** What the agent remembers about a person across their chats, shared by the service and its clients. */

import { z } from "zod";

/**
 * Every memory goes along with every request, so together they stay small: that needs no
 * search, and nothing relevant is ever missed. `characters` bounds one memory.
 */
export const memoryLimits = { characters: 300, total: 100, changes: 20, question: 2000, turns: 6 };

/** One line of plain text. Control and invisible characters could hide instructions in it. */
export const memoryTextSchema = z
  .string()
  .transform((text) => text.replace(/\s+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(1, "Write something to remember.")
      .max(memoryLimits.characters, `Keep a memory under ${memoryLimits.characters} characters.`)
      .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u, "Use plain text without hidden characters."),
  );

export const memorySchema = z.object({
  id: z.uuid(),
  text: z.string(),
  /** The chat it was last saved from. Absent: written in the settings, or that chat was deleted. */
  taskId: z.uuid().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MemoryDto = z.infer<typeof memorySchema>;

/** A person's memories, oldest first. While not `enabled`, chats neither read nor change them. */
export const memoriesSchema = z.object({
  enabled: z.boolean(),
  memories: z.array(memorySchema),
});
export type MemoriesDto = z.infer<typeof memoriesSchema>;

/**
 * All of it applies, or none. A new memory takes the place of those it `replaces`: with one
 * that is an edit, with several it merges them.
 */
export const memoryChangesSchema = z
  .strictObject({
    remember: z
      .array(
        z.strictObject({
          text: memoryTextSchema,
          replaces: z.array(z.uuid()).max(memoryLimits.total).default([]),
        }),
      )
      .max(memoryLimits.changes)
      .default([]),
    forget: z.array(z.uuid()).max(memoryLimits.total).default([]),
  })
  .refine(({ remember, forget }) => remember.length + forget.length > 0, "Nothing to change.");
export type MemoryChanges = z.infer<typeof memoryChangesSchema>;
export type MemoryChangesInput = z.input<typeof memoryChangesSchema>;

/** Memories from somewhere else, such as another assistant: one on each line, as a list or not. */
export const memoryImportSchema = z.strictObject({
  text: z
    .string()
    .max(memoryLimits.total * (memoryLimits.characters + 10), "This is too long to import.")
    .transform((text) =>
      text
        .split("\n")
        .map((line) => line.replace(/^\s*[-*•]\s+/, ""))
        .filter((line) => line.trim()),
    )
    .pipe(
      z
        .array(memoryTextSchema)
        .min(1, "Write something to remember.")
        .max(memoryLimits.total, `Import at most ${memoryLimits.total} memories at once.`),
    ),
});

/** What a change did, by ID only: the texts stay in one place, so forgetting removes them. */
export const memoryUpdateSchema = z.object({
  saved: z.array(z.uuid()),
  /** How many memories are gone, those a new one replaced not counted. */
  forgotten: z.int().nonnegative(),
});
export type MemoryUpdate = z.infer<typeof memoryUpdateSchema>;

export const memorySettingsSchema = z.strictObject({ enabled: z.boolean() });

/** Asking the agent on the settings page. The page holds the exchange, nothing stores it. */
export const memoryQuestionSchema = z.strictObject({
  message: z.string().trim().min(1).max(memoryLimits.question),
  /** What was said before, oldest first, so “the second one” means something. */
  turns: z
    .array(z.strictObject({ message: z.string().max(memoryLimits.question), reply: z.string() }))
    .max(memoryLimits.turns)
    .default([]),
});
export type MemoryQuestion = z.input<typeof memoryQuestionSchema>;
export const memoryAnswerSchema = memoriesSchema.extend({
  reply: z.string(),
  update: memoryUpdateSchema.optional(),
});
export type MemoryAnswer = z.infer<typeof memoryAnswerSchema>;
