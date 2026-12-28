import type { TaskDetailDto } from "@af/core/api-contract";
import { API_BASE_URL } from "@/lib/session";
import type { TimelineItem } from "@/lib/timeline";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long nothing asks again, in any chat, after a question was shown, answered or put away. */
export const QUIET_MS = { shown: 3 * DAY, answered: 7 * DAY, dismissed: 14 * DAY };

/** A chat that was picked up again long after its last answer is not a session any more. */
const RECENT_MS = 60 * MINUTE;

/** Enough back and forth to have an opinion, or fewer turns that took a while. */
export const isLongSession = (turns: number, workedMs: number) =>
  turns >= 5 || (turns >= 2 && workedMs >= 20 * MINUTE);

/** Whether to ask how the chat is going, if it is not too soon after the last time. */
export function isCheckInDue(
  task: Pick<
    TaskDetailDto,
    "workflow" | "status" | "agent" | "setupEnvironment" | "turns" | "finishedAt" | "planReady"
  >,
  items: readonly TimelineItem[],
  now = Date.now(),
): boolean {
  if (task.workflow !== "conversation" || task.agent || task.setupEnvironment) return false;
  // The plan stands where the question would.
  if (task.planReady) return false;
  // After a failure the person has something else on their mind.
  if (task.status !== "completed" || !task.finishedAt) return false;
  if (now - Date.parse(task.finishedAt) > RECENT_MS) return false;
  const worked = items.reduce(
    (total, item) => total + ((item.kind === "message" && item.completion?.totalMs) || 0),
    0,
  );
  return isLongSession(task.turns, worked);
}

const keyOf = (userId: string) => `agent-factory.check-in-quiet:${API_BASE_URL}:${userId}`;

export function isQuiet(userId: string, now = Date.now()): boolean {
  try {
    return Number(localStorage.getItem(keyOf(userId))) > now;
  } catch {
    // It could not be remembered that this was asked, so it never is.
    return true;
  }
}

/** Asks nothing for this long. Returns whether the browser will remember. */
export function keepQuiet(userId: string, ms: number, now = Date.now()): boolean {
  try {
    localStorage.setItem(keyOf(userId), String(now + ms));
    return true;
  } catch {
    return false;
  }
}
