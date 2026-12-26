/** What the agent proposes to do in plan mode, shared by the service and its clients. */

import { z } from "zod";

/** Counted in characters. A plan goes with every later message of its chat, so it has a limit. */
export const planLimits = { title: 120, text: 24_000 };

export const planSchema = z.object({
  /** What it is a plan for, in a few words. The text does not repeat it. */
  title: z.string().min(1).max(planLimits.title),
  /** Markdown. */
  text: z.string().min(1).max(planLimits.text),
});
export type Plan = z.infer<typeof planSchema>;

const COMMAND = /^\s*\/plan(?!\S)/i;
/**
 * What a message that starts with `/plan` asks a plan for. Undefined for any other message. The
 * command stays in the message, so that the chat shows it as it was written.
 */
export const planRequest = (text: string): string | undefined =>
  COMMAND.test(text) ? text.replace(COMMAND, "").trim() : undefined;

/** The plan as one Markdown document, to copy or to read in a terminal. */
export const planMarkdown = ({ title, text }: Plan) => `# ${title}\n\n${text}`;

/**
 * What a button says for the requester. Each is a message like any other, so the chat shows it
 * and the agent answers it. An approval also names the plan, which the service checks.
 */
export const planReplies = {
  approve: "Go ahead and implement this plan.",
  reject: "Don’t go ahead with this plan.",
};
