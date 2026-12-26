/** What a task's agent is doing right now, from its events. */
import { EFFORTS } from "@af/core/domain";
import {
  agentContextSchema,
  type AgentContext,
  type EventDto,
  type MessageTurn,
} from "@af/core/api-contract";
import { str } from "@/lib/payload";

export interface Activity {
  queuedMessages: ({ seq: number; text: string } & Pick<
    MessageTurn,
    "model" | "effort" | "planning"
  >)[];
  /** The last usage an agent reported. It outlives the run, so an idle chat still shows it. */
  context?: AgentContext | undefined;
  /** The tool call in flight. */
  tool?: { name: string; summary: string } | undefined;
}

export const emptyActivity = (): Activity => ({ queuedMessages: [] });

/** Usage stays known once an agent stops, but nothing is being compacted any more. */
const atRest = (context: AgentContext | undefined) =>
  context?.compacting ? { ...context, compacting: false } : context;

/** Returns a new activity; the one passed in is not changed. */
export function applyEvent(previous: Activity, event: EventDto): Activity {
  const p = event.payload;
  const next: Activity = { ...previous };
  switch (event.type) {
    case "message.queued":
      // What another agent wrote waits its turn too, but it is not the person's to edit.
      if (typeof p.text === "string" && !p.from)
        next.queuedMessages = [
          ...previous.queuedMessages,
          {
            seq: event.seq,
            text: p.text,
            model: str(p, "model"),
            effort: EFFORTS.find((effort) => effort === p.effort),
            planning: typeof p.planning === "boolean" ? p.planning : undefined,
          },
        ];
      break;
    case "message.edited": {
      const { queuedSeq, text } = p;
      if (typeof text === "string")
        next.queuedMessages = previous.queuedMessages.map((m) =>
          m.seq === queuedSeq ? { ...m, text } : m,
        );
      break;
    }
    case "message.removed":
    case "user.message":
      if (p.queuedSeq)
        next.queuedMessages = previous.queuedMessages.filter((m) => m.seq !== p.queuedSeq);
      if (p.queuedCount) next.queuedMessages = [];
      break;
    case "agent.tool": {
      const name = str(p, "tool", "name") ?? "tool";
      if (p.phase !== "finished")
        next.tool = { name, summary: str(p, "summary", "command", "path") ?? "" };
      else if (previous.tool?.name === name) next.tool = undefined;
      break;
    }
    case "task.log":
      if (p.kind === "agent.context")
        next.context = agentContextSchema.safeParse(p).data ?? previous.context;
      break;
    case "task.status":
      if (p.status !== "running") next.context = atRest(previous.context);
      break;
    case "task.completed":
    case "task.failed":
    case "task.cancelled":
      if (event.type === "task.cancelled") next.queuedMessages = [];
      // Nobody is working any more.
      next.context = atRest(previous.context);
      next.tool = undefined;
      break;
    default:
      break;
  }
  return next;
}

export function summarize(events: readonly EventDto[]): Activity {
  return events.reduce(applyEvent, emptyActivity());
}
