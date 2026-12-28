/** What is recorded of the chats' turns, for a deployment that sends traces to Braintrust. */

import {
  amendSpan,
  parseState,
  startSpan,
  type SaveFeedback,
  type SpanOptions,
  type Task,
} from "@af/core";

/** Each process that works on a turn, and whoever rates it later, writes to the same trace. */
const turnTrace = (taskId: string, turn: number) => `chat:${taskId}:turn:${turn}`;
const nameOf = ({ options }: Task) => (options.reviewOnly ? "Review question" : "Chat turn");

const SCORES = { bad: 0, fine: 0.5, good: 1 };

/** A turn can stop for a command and go on in another process, as the same trace. */
export function turnSpan(task: Task, options: Omit<SpanOptions, "name" | "type" | "trace">) {
  const { turn, intent } = parseState(task.state);
  return {
    name: nameOf(task),
    type: "task" as const,
    trace: turnTrace(task.id, turn),
    ...options,
    facts: {
      chat: task.id,
      turn,
      user: task.requesterId,
      parent_chat: task.agent?.parentId,
      intent,
      ...options.facts,
    },
  };
}

export const startTurn = (...turn: Parameters<typeof turnSpan>) => startSpan(turnSpan(...turn));

/** `turn`: the one that gave the rated response. Null for the chat as a whole. */
export function traceFeedback(
  task: Task,
  turn: number | null,
  { rating, reasons, details }: SaveFeedback,
): void {
  const about =
    turn === null
      ? { name: "Chat feedback", trace: `chat:${task.id}:feedback` }
      : { name: nameOf(task), type: "task" as const, trace: turnTrace(task.id, turn) };
  const facts = { feedback_reasons: reasons.join(", ") || null };
  amendSpan({
    ...about,
    scores: { [turn === null ? "Chat rating" : "Response rating"]: rating && SCORES[rating] },
    facts: { chat: task.id, user: task.requesterId, ...facts },
  });
  // People's own words have a row of their own, so that they do not replace the answer.
  const now = Date.now();
  amendSpan({
    name: "Feedback",
    type: "function",
    trace: about.trace,
    key: "feedback",
    startedAt: now,
    endedAt: now,
    output: () => (rating ? { rating, reasons, details } : null),
  });
}
