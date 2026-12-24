import { z } from "zod";

export const chatIntentSchema = z.enum(["ask", "plan", "edit"]);
export type ChatIntent = z.infer<typeof chatIntentSchema>;

/** Limits on the normalized content sent with a single turn. */
export const chatFileLimits = {
  count: 6,
  characters: 48_000,
  imageBase64: 2_000_000,
  firstPageBase64: 200_000,
  totalBase64: 4_000_000,
  edge: 1600,
  pixels: 1_600_000,
};
const name = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^/\\\p{Cc}\p{Cf}\p{Cs}]+$/u);
export const chatFileSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"),
    name,
    /** Optional PDF preview for the chat UI. The model receives only the text. */
    firstPagePng: z.string().min(60).max(chatFileLimits.firstPageBase64).base64().optional(),
    text: z
      .string()
      .min(1)
      .max(chatFileLimits.characters)
      .refine((s) => !!s.trim()),
  }),
  z.strictObject({
    kind: z.literal("image"),
    name,
    png: z.string().min(60).max(chatFileLimits.imageBase64).base64(),
  }),
]);
export type ChatFile = z.infer<typeof chatFileSchema>;

// A selected file's name is a display label, never a repository path.
export function chatFileNameProblem(filename: string) {
  if (
    !name.safeParse(filename).success ||
    !filename.trim() ||
    filename === "." ||
    filename === ".." ||
    /[:\x60]/.test(filename)
  )
    return "Choose a file with a simple name.";
  return undefined;
}

export function chatTextProblem(text: string) {
  if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replace(/[\n\r\t]/g, "")))
    return "This file contains binary data or hidden characters.";
  return undefined;
}

export function chatFileProblem(files: ChatFile[]) {
  let characters = 0,
    encoded = 0;
  for (const file of files) {
    if (file.kind === "text") characters += file.text.length;
    else encoded += file.png.length;
  }
  if (characters > chatFileLimits.characters)
    return "Attach up to 48,000 characters of text per message.";
  if (encoded > chatFileLimits.totalBase64)
    return "These images are too large together. Remove an image or use smaller ones.";
  return undefined;
}

export const messageFilesSchema = z
  .array(chatFileSchema)
  .min(1)
  .max(chatFileLimits.count)
  .refine((files) => !chatFileProblem(files));

export const chatAttachmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("files"), files: messageFilesSchema }),
  z
    .strictObject({
      kind: z.literal("source"),
      path: z.string().trim().min(1).max(480),
      startLine: z.int().positive(),
      endLine: z.int().positive().optional(),
    })
    .refine(
      (a) => a.endLine === undefined || (a.startLine <= a.endLine && a.endLine - a.startLine < 200),
    ),
  z.strictObject({ kind: z.literal("excerpt"), text: z.string().trim().min(1).max(8000) }),
  z.strictObject({
    kind: z.literal("screenshot"),
    png: z.string().min(60).max(180000).base64(),
    reviewed: z.literal(true),
  }),
]);
export type ChatAttachment = z.infer<typeof chatAttachmentSchema>;
// Upload references are only valid on the wire. Checkpoints and models always
// receive the resolved files, never a capability to read an unsent draft.
export const chatUploadSchema = z.strictObject({ id: z.uuid(), expiresAt: z.iso.datetime() });
export type ChatUpload = z.infer<typeof chatUploadSchema>;
const uploadsSchema = z.strictObject({
  kind: z.literal("uploads"),
  ids: z
    .array(z.uuid().toLowerCase())
    .min(1)
    .max(chatFileLimits.count)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const chatTurnSchema = z
  .strictObject({
    intent: chatIntentSchema,
    autoSelect: z.literal(true).optional(),
    approvedPlanId: z.uuid().optional(),
    attachment: z.union([chatAttachmentSchema, uploadsSchema]).optional(),
  })
  .refine((t) => !t.autoSelect || (t.intent === "ask" && !t.attachment))
  .refine((t) => !t.approvedPlanId || (t.intent === "edit" && !t.attachment));
export type ChatTurn = z.infer<typeof chatTurnSchema>;

const list = z.array(z.string().trim().min(1).max(600)).max(8);
export const planContentSchema = z.strictObject({
  changes: list.min(1),
  files: z.array(z.string().min(1).max(480)).max(24),
  tradeoffs: list.min(1),
  tests: list.min(1),
  questions: list,
});
export type PlanContent = z.infer<typeof planContentSchema>;

export const implementationPlanSchema = planContentSchema.extend({
  id: z.uuid(),
  version: z.int().positive(),
  turn: z.int().positive(),
  sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  draftRevision: z.uuid().optional(),
  /** Historical decision only. Never grants execution permission. */
  selectedOnTurn: z.int().positive().optional(),
  digest: z.string().optional(),
});
export type ImplementationPlan = z.infer<typeof implementationPlanSchema>;
