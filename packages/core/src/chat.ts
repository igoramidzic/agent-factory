import { z } from "zod";

export const chatIntentSchema = z.enum(["ask", "plan", "edit"]);
export type ChatIntent = z.infer<typeof chatIntentSchema>;
export const chatAttachmentSchema = z.discriminatedUnion("kind", [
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
export const chatTurnSchema = z
  .strictObject({
    intent: chatIntentSchema,
    autoSelect: z.literal(true).optional(),
    approvedPlanId: z.uuid().optional(),
    attachment: chatAttachmentSchema.optional(),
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
