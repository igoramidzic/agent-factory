import { z } from "zod";

const line = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\p{C}]+$/u);
const text = z
  .string()
  .trim()
  .min(1)
  .max(16000)
  .refine((s) => !/[^\P{C}\t\r\n]/u.test(s));
export const jiraIssueKey = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}-[1-9]\d{0,15}$/);
export const jiraProjectKey = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const account = z.string().regex(/^[a-zA-Z0-9:_-]{1,128}$/);
const issue = jiraIssueKey;
export const jiraWriteSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create"),
    project: jiraProjectKey,
    issueType: line,
    summary: line,
    description: text.optional(),
    assignee: account.optional(),
  }),
  z
    .strictObject({
      action: z.literal("update"),
      issue,
      summary: line.optional(),
      description: text.optional(),
      assignee: account.nullable().optional(),
    })
    .refine(
      (v) => v.summary !== undefined || v.description !== undefined || v.assignee !== undefined,
    ),
  z.strictObject({ action: z.literal("comment"), issue, body: text }),
  z.strictObject({
    action: z.literal("transition"),
    issue,
    transitionId: z.string().regex(/^\d{1,16}$/),
    transitionName: line,
  }),
]);
export type JiraWrite = z.infer<typeof jiraWriteSchema>;
