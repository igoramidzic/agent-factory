/**
 * Sub-agents: chats another chat's agent started. What their rows say, and which shape
 * each one wears. Pure: rows and events in, words out.
 */
import type { AgentRef, TaskDetailDto, TaskDto } from "@af/core/api-contract";
import { summarize, toolLabel, type TimelineItem } from "./activity";
import { STEP_LABEL } from "./steps";
import { isActive } from "./task-list";

/**
 * A chat's sub-agents each get a blob of their own, in the order it started them. Every
 * blob has its own outline and its own colour, so neither is the only thing that tells two
 * apart.
 */
export const AGENT_SHAPES = [
  { shape: "pebble", color: "text-chart-1" },
  { shape: "pick", color: "text-chart-5" },
  { shape: "bean", color: "text-chart-3" },
  { shape: "pillow", color: "text-chart-4" },
  { shape: "bloom", color: "text-chart-2" },
  { shape: "drop", color: "text-chart-6" },
  { shape: "peanut", color: "text-chart-7" },
  { shape: "amoeba", color: "text-chart-8" },
] as const;

export type AgentShapeName = (typeof AGENT_SHAPES)[number]["shape"];

/** The ninth sub-agent starts over with the first shape. */
export function agentShape(ordinal: number): (typeof AGENT_SHAPES)[number] {
  return AGENT_SHAPES[shapeIndex(ordinal)]!;
}

function shapeIndex(ordinal: number): number {
  const count = AGENT_SHAPES.length;
  return Number.isFinite(ordinal) ? ((Math.trunc(ordinal) % count) + count) % count : 0;
}

/**
 * How a sub-agent's blob moves while it works, in milliseconds: how long one swell takes and
 * how far into it the blob starts. Stepping by the golden ratio keeps neighbours well apart,
 * so blobs that appear together never move as one.
 */
export function agentPace(ordinal: number): { duration: number; offset: number } {
  const step = (shapeIndex(ordinal) * 0.618) % 1;
  const duration = Math.round(1300 + step * 700);
  // There and back is two swells.
  return { duration, offset: Math.round(step * 2 * duration) };
}

type Status = TaskDto["status"];

/** How a sub-agent's status reads where nothing more is known about it. */
export const AGENT_STATUS: Record<Status, string> = {
  queued: "Waiting to start",
  running: "Working",
  awaiting_input: "Waiting for an answer",
  completed: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

/** What a working chat is doing right now, from the latest activity its row carries. */
export function agentDoing(events: TaskDto["activity"]): string | undefined {
  if (!events?.length) return undefined;
  const { tool, step } = summarize(events);
  if (tool?.running)
    return toolLabel(
      [
        {
          kind: "tool",
          seq: 0,
          at: "",
          role: tool.role,
          name: tool.name,
          summary: tool.summary,
          result: undefined,
        },
      ],
      true,
    );
  // Between two tool calls it is only thinking, which "Working" already says.
  return step && /^(execution|draft|publication)\./.test(step) ? STEP_LABEL[step] : undefined;
}

/** The short line under a sub-agent's name: what it is doing, or how it ended. */
export function agentStatus(task: Pick<TaskDto, "status" | "mine" | "activity">): string {
  if (task.status === "running") return agentDoing(task.activity) ?? AGENT_STATUS.running;
  if (task.status === "awaiting_input" && task.mine) return "Needs your answer";
  return AGENT_STATUS[task.status];
}

/** The line under a chat that started sub-agents: how many, and how many are still at it. */
export function agentsSummary(agents: readonly Pick<TaskDto, "status">[]): string {
  const total = agents.length;
  const working = agents.filter(isActive).length;
  const all = `${total} sub-agent${total === 1 ? "" : "s"}`;
  if (!working) return all;
  return working === total ? `${all} working` : `${working} of ${all} working`;
}

/** A sub-agent as the chat that started it knows it, from its details or its own events. */
export interface KnownAgent extends AgentRef {
  /** Its chat's title, which the person can change. */
  title?: string | undefined;
  status?: Status | undefined;
  /** Put away: its chat can no longer be opened. */
  archived?: true | undefined;
}

/**
 * The sub-agents a chat started, oldest first. Its details name them with how each is
 * doing. Its events name the ones started since those details were read, and say how a
 * turn ended where the details do not.
 */
export function knownAgents(
  detail: TaskDetailDto["agents"],
  items: readonly TimelineItem[],
): KnownAgent[] {
  const known = new Map<string, KnownAgent>();
  const learn = (agent: KnownAgent) =>
    known.set(agent.taskId, { ...known.get(agent.taskId), ...agent });
  for (const item of items) {
    if (item.kind === "agents") {
      for (const { agent } of item.agents) if (agent) learn({ ...agent, status: "running" });
    } else if (item.kind === "tool" && item.agent && item.result && !item.result.failed) {
      // It was given more to do.
      learn({ ...item.agent, status: "running" });
    } else if (item.kind === "agentMessage") {
      const status = item.report?.outcome ?? known.get(item.from.taskId)?.status;
      learn({ ...item.from, status });
    }
  }
  // The details were read from the service, so they say more than the events can.
  for (const agent of detail ?? []) learn(agent);
  return [...known.values()].sort((a, b) => a.ordinal - b.ordinal);
}

/** How much of a long report shows before it is opened: about two lines of the chat. */
const PREVIEW = 280;

/** What a line of Markdown says, without the marks that format it. */
function plainLine(line: string): string {
  let text = line;
  // A line can open several blocks at once: a quoted list item, a task in a list.
  for (let before = ""; before !== text;) {
    before = text;
    text = text.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "");
  }
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|[\s(])[*_](?=\S)([^*_]+)(?<=\S)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * How a long report opens, as plain words: the same two lines whatever it starts with, be it
 * a heading, a list or a table. A brief one has no preview, since it is shown whole.
 */
export function reportPreview(report: string): string | undefined {
  const body = report.trim();
  if (body.length <= 320 && body.split("\n").length <= 5) return undefined;
  let preview = "";
  // Whether the next words start something new: a paragraph, a list item, a heading.
  let fresh = false;
  for (const line of body
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?\s*>/gi, " ")
    .split("\n")) {
    // Blank lines, code fences, rules and the line under a table's head say nothing.
    if (/^\s*(?:`{3,}|~{3,})/.test(line) || /^[\s|:*_-]*$/.test(line)) {
      fresh = true;
      continue;
    }
    const words = plainLine(line);
    if (!words) continue;
    const starts = fresh || /^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(line);
    if (preview) preview += starts && !/[.!?:;,…]$/.test(preview) ? " · " : " ";
    preview += words;
    fresh = false;
    if (preview.length > PREVIEW) break;
  }
  if (!preview) preview = body.replace(/\s+/g, " ");
  return preview.length > PREVIEW ? preview.slice(0, PREVIEW).trimEnd() + "…" : preview;
}
