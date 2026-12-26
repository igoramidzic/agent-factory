import { planRequest, type Plan, type TaskDto } from "@af/core/api-contract";
import type { TimelineItem } from "@/lib/timeline";

/** A plan the agent proposed, by the event it came with. */
export interface ProposedPlan extends Plan {
  seq: number;
  /** The turn it ended. */
  turn: number;
  /** The person went ahead with it. */
  approved: boolean;
}

/** The plans of a chat, in the order they were proposed. */
export function knownPlans(items: readonly TimelineItem[]): ProposedPlan[] {
  const approved = new Set(
    items.flatMap((item) => (item.kind === "user" && item.approvesPlan) || []),
  );
  return items.flatMap((item) => {
    const { plan, seq } = (item.kind === "message" && item.completion) || {};
    return plan && seq !== undefined ? [{ ...plan, seq, approved: approved.has(seq) }] : [];
  });
}

/** The plan the chat stopped with, while it waits for the person to decide. */
export function waitingPlan(
  task: Pick<TaskDto, "planReady" | "turns"> | undefined,
  plans: readonly ProposedPlan[],
): ProposedPlan | undefined {
  const last = plans.at(-1);
  // The chat's own snapshot can be ahead of its events, or behind them.
  return task?.planReady && last?.turn === task.turns ? last : undefined;
}

/**
 * Whether the next message is one for plan mode, and what it has to say of it. Like the model,
 * a choice in the box wins over the messages that wait, and those over the chat itself.
 */
export function planChoice(
  chat: { planning?: boolean | undefined },
  queued: readonly { planning?: boolean | undefined }[],
  draft: { text: string; planning?: boolean | undefined },
) {
  const now = !!chat.planning;
  const kept = queued.findLast((message) => message.planning !== undefined)?.planning ?? now;
  const on = draft.planning ?? kept;
  const planning = planRequest(draft.text) !== undefined || on;
  return {
    planning,
    /** Whether it is on without a `/plan` that is being typed, which would otherwise undo itself. */
    on,
    /** What it is when nothing is chosen in the box. */
    kept,
    change: planning !== now || planning !== kept ? planning : undefined,
  };
}
