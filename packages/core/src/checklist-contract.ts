/** What the agent says it will do in a turn, step by step, shared by the service and its clients. */

import { z } from "zod";

/** Short enough to take in at a glance. `step` and `intro` count characters. */
export const checklistLimits = { steps: 12, step: 100, intro: 200 };

const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u);

/**
 * The whole list as it stands. Each update replaces the one before it, so the latest is all
 * a client needs. Progress is one number: steps are done in order, the one after the last
 * finished step is in progress, and no list can show two at once.
 */
export const checklistSchema = z.object({
  /** One sentence to the requester on what this turn is about to do. */
  intro: line(checklistLimits.intro).optional(),
  steps: z.array(line(checklistLimits.step)).min(1).max(checklistLimits.steps),
  /** How many steps are finished, counted from the top. */
  done: z.int().nonnegative(),
});
export type Checklist = z.infer<typeof checklistSchema>;

export const checklistDone = ({ steps, done }: Pick<Checklist, "steps" | "done">) =>
  done >= steps.length;
